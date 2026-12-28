/**
 * What Meta says about the campaigns that ran (day 20, D30), as the hidden tasks of campaign-sync-tasks.ts.
 *
 * Status, per ad account, four calls however many campaigns: the ad account, its campaigns, ad sets, ads.
 * - A change made in Ads Manager (name, on or off, budget, end date) is taken over into our record, never
 *   undone, and logged. Our own change that is under way, or was just made, wins over an older answer.
 * - Told once, when it happens: the ad is rejected, the ad account can no longer run ads, a total budget is
 *   nearly spent.
 * Numbers, per ad account, four calls: campaigns, ad sets, ads, and the whole ad account since the first of
 * the month (for the monthly limit). The nightly run asks one more: how often one person saw each campaign in
 * the last 7 full days (day 21, for the dashboard's warning).
 *
 * One ad account that cannot be read never stops the others; the next run tries again.
 */
import type { CampaignOutsideField } from '@marketing-os/contracts';
import {
  checkAdAccount,
  readAdAccount,
  readInsights,
  readLiveCampaign,
  readLiveCampaigns,
  type InsightsLevel,
  type LiveAd,
  type LiveAdSet,
  type LiveCampaign,
} from '@marketing-os/connector-meta';
import { getContext, recordActivity, type Logger } from '@marketing-os/core';
import type { AdMetricsLevel, TenantTransaction } from '@marketing-os/db';
import type { Gateway } from '../gateway.js';
import { APPROVER_ROLES, notifyRoles } from '../notifications.js';
import { moneyText } from '../ad-spend.js';
import {
  closeLinkClicks,
  dayIn,
  daysBefore,
  firstDayWithoutLinkClicks,
  readResults,
  refreshAccountSpend,
  saveFrequency,
  saveInsights,
  type AdAccountRef,
} from './ad-metrics.js';
import {
  budgetChanged,
  CAMPAIGN_INCLUDE,
  changing,
  NO_CHANGE,
  partsOf,
  STOPPED,
  type CampaignRow,
} from './campaign-store.js';
import {
  ensureCampaignSync,
  INSIGHTS_SYNC_MS,
  repeatSync,
  type SyncTask,
} from './campaign-sync-tasks.js';
import type { MetaConnections } from './connections.js';
import { enforceMonthlyLimit } from './monthly-limit.js';
import { checkNoLeads } from './no-leads.js';

/** IDs in one filter of Meta: a longer list is asked for in parts. */
const IDS_PER_CALL = 50;
/** Meta's lists may lag behind a write of ours by a moment. */
const JUST_CHANGED_MS = 2 * 60 * 1000;
/** Numbers are read this long after a campaign stopped, and corrected this far back. */
export const INSIGHTS_DAYS = 7;
/** Meta keeps the numbers of a day for 37 months; 36 leaves room for the days in a month. */
const META_KEEPS_DAYS = 36 * 30;
const DAY_MS = 86_400_000;
/** A total budget: told when this much is spent. */
const NEARLY_SPENT_PERCENT = 90;

export interface CampaignSyncOptions {
  connections: Pick<MetaConnections, 'withMeta' | 'syncAssetsNow'>;
  /** For the pause at the monthly limit. */
  gateway: Pick<Gateway, 'execute'>;
  now?: () => Date;
}
export interface SyncRun {
  taskId: string | undefined;
  logger: Logger;
}
export interface CampaignSync {
  status(run: SyncRun): Promise<{ accounts: number; changed: number; repeating: boolean }>;
  /** Today; `lastDays`: the nightly look back. */
  insights(
    run: SyncRun & { lastDays: boolean },
  ): Promise<{ accounts: number; rows: number; repeating: boolean }>;
  /** Whether a Page stopped bringing leads (day 23, no-leads.ts); asks our database only. */
  noLeads(run: SyncRun): Promise<{ pages: number; alerted: number; repeating: boolean }>;
}

type Account = AdAccountRef & { name: string; campaigns: CampaignRow[] };

const chunks = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / IDS_PER_CALL) }, (_, i) =>
    items.slice(i * IDS_PER_CALL, (i + 1) * IDS_PER_CALL),
  );

const metaStateOf = (status: string) =>
  status === 'ACTIVE' ? 'active' : status === 'DELETED' ? 'deleted' : 'paused';
/** Our name without the mark a create puts behind it (campaign-spec.ts). */
const plainName = (name: string) => name.replace(/ \[MOS-[0-9a-f]+\]$/i, '').slice(0, 200);

/** The budget Meta has, on the campaign or on its ad set; null: not to be seen. */
function liveBudget(campaign: LiveCampaign, adSet: LiveAdSet | undefined) {
  for (const [level, node] of [
    ['campaign', campaign],
    ['ad_set', adSet],
  ] as const) {
    if (typeof node?.daily_budget === 'number') {
      return { level, type: 'daily' as const, minor: node.daily_budget };
    }
    if (typeof node?.lifetime_budget === 'number') {
      return { level, type: 'lifetime' as const, minor: node.lifetime_budget };
    }
  }
  return null;
}

export function createCampaignSync(options: CampaignSyncOptions): CampaignSync {
  const now = options.now ?? (() => new Date());
  const { withMeta } = options.connections;
  const db = () => getContext().db;

  /** The campaigns by ad account. */
  function byAccount(rows: readonly CampaignRow[]): Account[] {
    const accounts = new Map<string, Account>();
    for (const row of rows) {
      const account = accounts.get(row.adAccountExternalId) ?? {
        adAccountExternalId: row.adAccountExternalId,
        currency: row.currency,
        timezone: row.timezone,
        name: row.adAccountName,
        campaigns: [],
      };
      account.campaigns.push(row);
      accounts.set(row.adAccountExternalId, account);
    }
    return [...accounts.values()];
  }

  /** Each ad account on its own: an error is logged, and the next one has its turn. */
  async function each(
    accounts: readonly Account[],
    logger: Logger,
    work: (account: Account) => Promise<void>,
  ): Promise<void> {
    for (const account of accounts) {
      try {
        await work(account);
      } catch (error) {
        logger.warn(
          { adAccountExternalId: account.adAccountExternalId, err: error },
          'campaign sync: ad account not read',
        );
      }
      // Also when Meta did not answer: the limit may have been lowered since.
      try {
        await enforceMonthlyLimit(account, options.gateway, now());
      } catch (error) {
        logger.error(
          { adAccountExternalId: account.adAccountExternalId, err: error },
          'monthly limit not enforced',
        );
      }
    }
  }

  /** The other tasks go on as well, if their chain was broken. */
  async function again(task: SyncTask, taskId: string | undefined, afterMs?: number) {
    const repeating = await repeatSync(task, taskId, now(), afterMs);
    if (repeating) await db().$transaction((tx) => ensureCampaignSync(tx, now()));
    return repeating;
  }

  // ---- Status --------------------------------------------------------------------------------------------

  /** The ad account itself: the asset sync tells the Owners when it can no longer run ads. */
  async function lookAtAccount(account: Account): Promise<void> {
    const live = checkAdAccount(
      await withMeta((token, client) => readAdAccount(client, token, account.adAccountExternalId)),
    );
    const asset = await db().connectedAsset.findFirst({
      where: { kind: 'ad_account', externalId: account.adAccountExternalId },
      select: { connectedAccountId: true, details: true, spendCapMinor: true },
    });
    if (asset === null) return;
    const before = asset.details as { cannotRunReason?: unknown };
    const cap = asset.spendCapMinor === null ? null : Number(asset.spendCapMinor);
    if ((before.cannotRunReason ?? null) === live.cannotRunReason && cap === live.spendCapMinor) {
      return;
    }
    await options.connections.syncAssetsNow(asset.connectedAccountId, 'daily');
  }

  async function tell(
    tx: TenantTransaction,
    row: CampaignRow,
    type: string,
    title: string,
    body: string,
    dedupeKey?: string,
  ): Promise<void> {
    await notifyRoles(
      APPROVER_ROLES,
      {
        type,
        title,
        body,
        path: `/ads/campaigns/${row.id}`,
        entity: { type: 'campaign', id: row.id },
        ...(dedupeKey === undefined ? {} : { dedupeKey }),
      },
      tx,
    );
  }

  /** Writes what Meta has now, unless the row changed since it was read. True: something was changed there. */
  async function takeOver(
    row: CampaignRow,
    live: LiveCampaign | null,
    adSetLive: LiveAdSet | undefined,
    adLive: LiveAd | undefined,
  ): Promise<boolean> {
    const at = now();
    const { adSet, ad } = partsOf(row);
    const entity = { type: 'campaign', id: row.id };
    const where = { id: row.id, updatedAt: row.updatedAt };
    const stopped = (STOPPED as readonly string[]).includes(row.status);

    if (live === null || live.status === 'DELETED' || live.status === 'ARCHIVED') {
      // One that never ran keeps its status: deleting it here, or a retry, says what is wrong.
      if (stopped) return false;
      return db().$transaction(async (tx) => {
        const ended = await tx.campaign.updateMany({
          where,
          data: {
            status: 'ended',
            endedAt: at,
            metaState: live?.status === 'ARCHIVED' ? 'paused' : 'deleted',
            changedOutsideAt: at,
            changedOutsideFields: ['status'],
            ...NO_CHANGE,
          },
        });
        if (ended.count !== 1) return false;
        await recordActivity('campaign.ended', entity, null, { cause: 'deleted' }, tx);
        return true;
      });
    }

    const state = metaStateOf(live.status);
    if (stopped && state !== 'active') {
      // Paused as we thought, or as we hoped: from now on we know.
      if (row.metaState === 'active') {
        await db().campaign.updateMany({ where, data: { metaState: 'paused' } });
      }
      return false;
    }
    const fields: CampaignOutsideField[] = [];
    const from: Record<string, string | number | null> = {};
    const to: Record<string, string | number | null> = {};
    const changed = (field: CampaignOutsideField, a: string | number | null, b: typeof a) => {
      fields.push(field);
      from[field] = a;
      to[field] = b;
    };
    const status = state === 'active' ? 'active' : 'paused';
    if (status !== row.status) changed('status', row.status, status);
    const name = plainName(live.name);
    if (name !== '' && name !== row.name) changed('name', row.name, name);
    const budget = liveBudget(live, adSetLive);
    const sameBudget =
      budget === null ||
      (budget.minor === Number(row.budgetMinor) &&
        budget.type === row.budgetType &&
        budget.level === row.budgetLevel);
    // A change of ours that we thought had failed did arrive.
    const ownBudget =
      !sameBudget &&
      row.changeKind === 'budget' &&
      row.changeStatus === 'failed' &&
      budget.minor === Number(row.changeBudgetMinor ?? 0);
    if (!sameBudget && !ownBudget) changed('budget', Number(row.budgetMinor), budget.minor);
    const endsAt = adSetLive === undefined ? row.endsAt : adSetLive.end_time;
    const endOf = (date: Date | null) => (date === null ? null : Math.floor(date.getTime() / 1000));
    if (endOf(endsAt) !== endOf(row.endsAt)) {
      changed('end_date', row.endsAt?.toISOString() ?? null, endsAt?.toISOString() ?? null);
    }
    const over = endsAt !== null && endsAt <= at;
    const delivery = (adLive ?? live).effective_status.slice(0, 40);

    return db().$transaction(async (tx) => {
      const saved = await tx.campaign.updateMany({
        where,
        data: {
          status: over ? 'ended' : status,
          metaState: state,
          name: name === '' ? row.name : name,
          endsAt,
          deliveryStatus: delivery,
          deliveryCheckedAt: at,
          ...(over ? { endedAt: at } : {}),
          ...(status === 'active'
            ? {
                pausedAt: null,
                pausedReason: null,
                activatedAt: row.activatedAt ?? at,
                ...(row.status === 'active' ? {} : { runningSince: at }),
              }
            : row.status === 'paused'
              ? {}
              : { pausedAt: at, pausedReason: 'outside' as const }),
          ...(stopped
            ? { failedStep: null, problemCode: null, problemMessage: null, problemNextStep: null }
            : {}),
          ...(sameBudget
            ? {}
            : {
                ...budgetChanged(row, budget.minor, at),
                budgetType: budget.type,
                budgetLevel: budget.level,
              }),
          // What failed has happened after all, or no longer matters.
          ...(fields.includes('status') || ownBudget ? NO_CHANGE : {}),
          ...(fields.length === 0 ? {} : { changedOutsideAt: at, changedOutsideFields: fields }),
        },
      });
      if (saved.count !== 1) return false;
      if (adSetLive !== undefined) {
        await tx.adSet.update({
          where: { id: adSet.id },
          data: {
            metaState: metaStateOf(adSetLive.status),
            deliveryStatus: adSetLive.effective_status.slice(0, 40),
          },
        });
      }
      if (adLive !== undefined) {
        await tx.ad.update({
          where: { id: ad.id },
          data: { metaState: metaStateOf(adLive.status), deliveryStatus: delivery },
        });
        if (delivery === 'DISAPPROVED' && row.deliveryStatus !== 'DISAPPROVED') {
          await tell(
            tx,
            row,
            'campaign.ad_rejected',
            `Facebook rejected the ad: ${name}`,
            'It is not shown. Open the ad in Meta Ads Manager to see why; you can ask for another review there, or make a new campaign.',
          );
        }
      }
      if (ownBudget) {
        const money = (amountMinor: number) => ({ amountMinor, currency: row.currency });
        await recordActivity(
          'campaign.budget_changed',
          entity,
          null,
          { from: money(Number(row.budgetMinor)), to: money(budget.minor) },
          tx,
        );
      }
      if (fields.length > 0) {
        await recordActivity('campaign.changed_outside', entity, null, { fields, from, to }, tx);
      }
      if (over) await recordActivity('campaign.ended', entity, null, { cause: 'end_date' }, tx);
      return fields.length > 0;
    });
  }

  async function syncStatus(account: Account): Promise<number> {
    await lookAtAccount(account);
    let changed = 0;
    for (const part of chunks(account.campaigns)) {
      const ids = part.flatMap((row) => row.metaCampaignId ?? []);
      const lists = await withMeta((token, client) =>
        readLiveCampaigns(client, token, account.adAccountExternalId, ids),
      );
      for (const row of part) {
        const id = row.metaCampaignId;
        if (id === null) continue;
        const { adSet, ad } = partsOf(row);
        // Lists leave out what was deleted or archived.
        const live =
          lists.campaigns.get(id) ??
          (await withMeta((token, client) =>
            readLiveCampaign(client, token, account.adAccountExternalId, id),
          ));
        const took = await takeOver(
          row,
          live,
          lists.adSets.get(adSet.metaAdSetId ?? ''),
          lists.ads.get(ad.metaAdId ?? ''),
        );
        if (took) changed += 1;
      }
    }
    return changed;
  }

  // ---- Numbers -------------------------------------------------------------------------------------------

  async function syncInsights(account: Account, lastDays: boolean): Promise<number> {
    const at = now();
    const until = dayIn(at, account.timezone);
    const ours = new Map(
      account.campaigns.flatMap((row): [string, string][] =>
        row.metaCampaignId === null ? [] : [[row.metaCampaignId, row.id]],
      ),
    );
    // The night after the release of day 22 reads the older days once more, for their link clicks.
    const old = lastDays ? await firstDayWithoutLinkClicks([...ours.values()]) : null;
    const usual = lastDays ? daysBefore(until, INSIGHTS_DAYS) : until;
    const oldest = daysBefore(until, META_KEEPS_DAYS);
    const since = old === null || old >= usual ? usual : old < oldest ? oldest : old;
    // The month first: it is what the limit is measured with.
    await refreshAccountSpend(withMeta, account, at);
    let rows = 0;
    for (const campaignIds of chunks([...ours.keys()])) {
      for (const [level, stored] of [
        ['campaign', 'campaign'],
        ['adset', 'ad_set'],
        ['ad', 'ad'],
      ] as const satisfies readonly (readonly [InsightsLevel, AdMetricsLevel])[]) {
        const found = await withMeta((token, client) =>
          readInsights(client, token, account.adAccountExternalId, {
            level,
            since,
            until,
            currency: account.currency,
            campaignIds,
          }),
        );
        rows += await saveInsights(account, stored, found, at, ours);
      }
    }
    if (old !== null) await closeLinkClicks([...ours.values()], old);
    await tellNearlySpent(account);
    if (lastDays) {
      for (const ids of chunks([...ours])) {
        await saveFrequency(withMeta, account, new Map(ids), until);
      }
    }
    return rows;
  }

  /** Once for each total budget: a raised one is told again. */
  async function tellNearlySpent(account: Account): Promise<void> {
    const rows = account.campaigns.filter(
      (row) => row.budgetType === 'lifetime' && row.status === 'active',
    );
    if (rows.length === 0) return;
    const results = await readResults(
      rows.map((row) => row.id),
      ['campaign'],
      {},
    );
    for (const row of rows) {
      const spent = results.get(row.metaCampaignId ?? '')?.spent ?? 0;
      const budget = Number(row.budgetMinor);
      if (spent * 100 < NEARLY_SPENT_PERCENT * budget) continue;
      const text = (amountMinor: number) => moneyText({ amountMinor, currency: row.currency });
      await db().$transaction((tx) =>
        tell(
          tx,
          row,
          'campaign.budget_nearly_spent',
          `The budget is nearly spent: ${row.name}`,
          `${text(spent)} of ${text(budget)} is spent. The campaign stops when it is used up. You can raise the budget.`,
          `campaign.budget_nearly_spent:${row.id}:${String(budget)}`,
        ),
      );
    }
  }

  return {
    async status({ taskId, logger }) {
      const at = now();
      const rows = await db().campaign.findMany({
        where: {
          metaCampaignId: { not: null },
          status: { in: ['active', 'paused', ...STOPPED] },
        },
        include: CAMPAIGN_INCLUDE,
        orderBy: { id: 'asc' },
      });
      const watched = rows.filter((row) => row.status === 'active' || row.status === 'paused');
      const running = rows.some(
        (row) => row.status === 'active' || row.metaState === 'active' || row.changeStatus !== null,
      );
      if (watched.length === 0 && !running) {
        return { accounts: 0, changed: 0, repeating: false };
      }
      // A change of ours under way, or a moment old, is not compared with an answer that may be older.
      const accounts = byAccount(
        rows.filter(
          (row) => !changing(row, at) && at.getTime() - row.updatedAt.getTime() >= JUST_CHANGED_MS,
        ),
      );
      let changed = 0;
      await each(accounts, logger, async (account) => {
        changed += await syncStatus(account);
      });
      return {
        accounts: accounts.length,
        changed,
        repeating: await again('status', taskId, running ? undefined : INSIGHTS_SYNC_MS),
      };
    },

    async insights({ taskId, logger, lastDays }) {
      const since = new Date(now().getTime() - INSIGHTS_DAYS * DAY_MS);
      const rows = await db().campaign.findMany({
        where: {
          metaCampaignId: { not: null },
          OR: [
            { status: 'active' },
            // Perhaps on: a pause we never heard back from.
            { status: { in: ['paused', ...STOPPED] }, metaState: 'active' },
            { status: 'paused', pausedAt: { gte: since } },
            { status: 'ended', endedAt: { gte: since } },
            // Read before day 22: their link clicks are still to come.
            ...(lastDays ? [{ metrics: { some: { linkClicks: null } } }] : []),
          ],
        },
        include: CAMPAIGN_INCLUDE,
        orderBy: { id: 'asc' },
      });
      // None: started again with the next campaign that is switched on.
      if (rows.length === 0) return { accounts: 0, rows: 0, repeating: false };
      const accounts = byAccount(rows);
      let saved = 0;
      await each(accounts, logger, async (account) => {
        saved += await syncInsights(account, lastDays);
      });
      return {
        accounts: accounts.length,
        rows: saved,
        repeating: await again(lastDays ? 'resync' : 'insights', taskId),
      };
    },

    async noLeads({ taskId }) {
      const alive = await db().campaign.count({
        where: { metaCampaignId: { not: null }, status: { in: ['active', 'paused'] } },
      });
      // None: started again with the next campaign that is switched on.
      if (alive === 0) return { pages: 0, alerted: 0, repeating: false };
      const result = await checkNoLeads(now());
      return { ...result, repeating: await again('no_leads', taskId) };
    },
  };
}
