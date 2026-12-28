/**
 * Changing a campaign that ran (day 20, D30). Runs in the worker only; what may be changed, and who had to
 * approve it, was decided by the gateway (campaign-changes.ts).
 *
 * - Pause works whatever the two publish switches say: it stops spending. Each campaign on its own, so one
 *   that Meta refuses never keeps the others running. A pause that does not arrive is told to the people who
 *   can pause it in Ads Manager.
 * - Resume and budget look at both switches before every write, and at the checks of campaign-last-checks.ts.
 *   A resume switches the campaign on last, and writes down that it may be on before it asks: whatever goes
 *   wrong after that, it is paused again.
 * - Our record changes when Meta said yes, never before.
 */
import type { CampaignChangeKind, Money } from '@marketing-os/contracts';
import {
  MetaApiError,
  readLiveCampaign,
  readObjectStatus,
  setObjectBudget,
  setObjectStatus,
} from '@marketing-os/connector-meta';
import { AppError, getContext, recordActivity } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { notifyRoles, notifyUsers, APPROVER_ROLES } from '../notifications.js';
import { moneyText } from '../ad-spend.js';
import { readResults } from './ad-metrics.js';
import { createHolds, letGo, Superseded, type CampaignRun, type Hold } from './campaign-hold.js';
import { checkSpend, resumeChecks, Stop, type LastChecksOptions } from './campaign-last-checks.js';
import { changeProblem, isRetryable, PROBLEMS, type Problem } from './campaign-problems.js';
import {
  budgetChanged,
  CAMPAIGN_INCLUDE,
  deliveryOf,
  NO_CHANGE,
  NO_HOLD,
  onHold,
  partsOf,
  type CampaignRow,
} from './campaign-store.js';
import { ensureCampaignSync } from './campaign-sync-tasks.js';
import { metaCallError } from './errors.js';
import { metaCampaignChangeJob } from './jobs.js';
import type { PublishSwitch } from './publish-switch.js';

export interface CampaignControlOptions extends Omit<LastChecksOptions, 'now'> {
  switchedOn: PublishSwitch;
  now?: () => Date;
}

export interface CampaignControl {
  /** Every campaign that names the job. `again`: also those already paused, once more. */
  pause(run: CampaignRun & { again: boolean }): Promise<{ paused: number; failed: number }>;
  change(run: CampaignRun): Promise<{ outcome: 'done' | 'failed' | 'not_current' | 'held' }>;
}

const describeForLog = (error: unknown) =>
  error instanceof MetaApiError
    ? {
        metaCode: error.info.code,
        metaSubcode: error.info.subcode,
        metaTraceId: error.info.fbtraceId,
      }
    : {};

export function createCampaignControl(options: CampaignControlOptions): CampaignControl {
  const now = options.now ?? (() => new Date());
  const checks: LastChecksOptions = { ...options, now };
  const { withMeta } = options.connections;
  const { keep, take, current } = createHolds(now);
  const db = () => getContext().db;
  const entity = (row: { id: string }) => ({ type: 'campaign', id: row.id });

  async function failed(
    tx: TenantTransaction,
    row: CampaignRow,
    kind: CampaignChangeKind,
    problem: Problem,
    error: unknown,
  ): Promise<void> {
    await recordActivity(
      'campaign.change_failed',
      entity(row),
      null,
      { change: kind, problem: problem.code, ...describeForLog(error) },
      tx,
    );
    const to = { path: `/ads/campaigns/${row.id}`, entity: entity(row) };
    const body = `${problem.message} ${problem.nextStep}`;
    const requester = row.changeRequestedByUserId;
    if (kind === 'pause') {
      const notification = {
        ...to,
        type: 'campaign.pause_failed',
        title: `Not paused on Facebook: ${row.name}`,
        body,
        dedupeKey: `campaign.pause_failed:${row.id}:${row.jobId ?? ''}`,
      };
      await notifyRoles(APPROVER_ROLES, notification, tx);
      if (requester !== null) await notifyUsers([requester], notification, tx);
      return;
    }
    const notification = {
      ...to,
      type: 'campaign.change_failed',
      title:
        kind === 'resume' ? `Not resumed: ${row.name}` : `The budget was not changed: ${row.name}`,
      body,
    };
    if (requester === null) await notifyRoles(APPROVER_ROLES, notification, tx);
    else await notifyUsers([requester], notification, tx);
  }

  const setStatus = (row: CampaignRow, id: string, status: 'ACTIVE' | 'PAUSED') =>
    withMeta((token, client) =>
      setObjectStatus(client, token, row.adAccountExternalId, id, status),
    );

  /** Meta refused: perhaps because the campaign is gone, which is as good as paused. */
  async function isGone(row: CampaignRow, id: string, error: unknown): Promise<boolean> {
    if (!(error instanceof MetaApiError) || error.kind !== 'unknown') return false;
    const live = await withMeta((token, client) =>
      readLiveCampaign(client, token, row.adAccountExternalId, id),
    ).catch(() => undefined);
    return live === null || live?.status === 'DELETED' || live?.status === 'ARCHIVED';
  }

  // ---- Pause ---------------------------------------------------------------------------------------------

  async function pauseOne(row: CampaignRow, jobId: string, again: boolean): Promise<void> {
    const { adSet, ad } = partsOf(row);
    const ran = row.status === 'active' || row.status === 'paused';
    // One that waits for its start is paused on Meta already; its task was stopped with the request.
    const id = row.status === 'scheduled' ? null : row.metaCampaignId;
    let gone = false;
    if (id !== null) {
      try {
        await setStatus(row, id, 'PAUSED');
      } catch (error) {
        gone = await isGone(row, id, error);
        if (!gone) throw error;
      }
    }
    const paused = { metaState: 'paused' as const };
    const parts: [string | null, () => Promise<unknown>][] = [
      [
        adSet.metaAdSetId,
        () => db().adSet.updateMany({ where: { id: adSet.id, metaState: 'active' }, data: paused }),
      ],
      [
        ad.metaAdId,
        () => db().ad.updateMany({ where: { id: ad.id, metaState: 'active' }, data: paused }),
      ],
    ];
    // Stopped while it was switched on: its parts too, so that all of it counts as never started.
    if (!ran && !gone && id !== null) {
      for (const [partId, save] of parts) {
        if (partId === null) continue;
        await setStatus(row, partId, 'PAUSED');
        await save();
      }
    }
    await db().$transaction(async (tx) => {
      const at = now();
      const kept = await tx.campaign.updateMany({
        where: { id: row.id, jobId },
        data: {
          ...NO_CHANGE,
          ...(id === null ? {} : { metaState: gone ? 'deleted' : 'paused' }),
          ...(!ran
            ? {}
            : gone
              ? { status: 'ended', endedAt: at }
              : {
                  status: 'paused',
                  pausedAt: row.pausedAt ?? at,
                  pausedReason: row.changePauseReason ?? row.pausedReason ?? 'person',
                }),
        },
      });
      if (kept.count !== 1 || again) return;
      await recordActivity(
        gone && ran ? 'campaign.ended' : 'campaign.paused',
        entity(row),
        null,
        { cause: gone && ran ? 'deleted' : (row.changePauseReason ?? 'person') },
        tx,
      );
    });
  }

  // ---- Resume and budget ---------------------------------------------------------------------------------

  /** Before every write that may spend. */
  async function guard(hold: Hold): Promise<void> {
    await keep(hold);
    if (!(await options.switchedOn())) throw new Stop('publishing_off', PROBLEMS.switchedOff);
  }

  async function resume(hold: Hold): Promise<void> {
    let row = await current(hold);
    await guard(hold);
    await resumeChecks(checks, row);
    const { adSet, ad } = partsOf(row);
    const campaignId = row.metaCampaignId;
    if (campaignId === null || adSet.metaAdSetId === null || ad.metaAdId === null) {
      throw new Error(`Campaign ${row.id} is not complete.`);
    }
    if (ad.metaState !== 'active') {
      await guard(hold);
      await setStatus(row, ad.metaAdId, 'ACTIVE');
      await db().ad.update({ where: { id: ad.id }, data: { metaState: 'active' } });
    }
    if (adSet.metaState !== 'active') {
      await guard(hold);
      await setStatus(row, adSet.metaAdSetId, 'ACTIVE');
      await db().adSet.update({ where: { id: adSet.id }, data: { metaState: 'active' } });
    }
    await guard(hold);
    // From here on it may be on, whether we hear back or not.
    await keep(hold, { metaState: 'active' });
    await setStatus(row, campaignId, 'ACTIVE');
    const adId = ad.metaAdId;
    const delivery = await withMeta((token, client) =>
      readObjectStatus(client, token, row.adAccountExternalId, adId),
    ).then(
      (answer) => answer.effectiveStatus?.slice(0, 40) ?? null,
      () => null,
    );
    row = await current(hold);
    const at = now();
    await db().$transaction(async (tx) => {
      await keep(
        hold,
        {
          ...NO_CHANGE,
          ...letGo,
          status: 'active',
          runningSince: at,
          pausedAt: null,
          pausedReason: null,
          ...NO_HOLD,
          deliveryStatus: delivery,
          deliveryCheckedAt: at,
        },
        tx,
      );
      await ensureCampaignSync(tx, at);
      await recordActivity(
        'campaign.resumed',
        entity(row),
        null,
        {
          delivery: delivery === null ? null : deliveryOf(delivery),
          ...(onHold(row) ? { holdLifted: row.holdKind } : {}),
        },
        tx,
      );
    });
  }

  async function budget(hold: Hold): Promise<void> {
    const row = await current(hold);
    const { adSet } = partsOf(row);
    const toMinor = Number(row.changeBudgetMinor ?? 0);
    const money = (amountMinor: number): Money => ({ amountMinor, currency: row.currency });
    const objectId = row.budgetLevel === 'campaign' ? row.metaCampaignId : adSet.metaAdSetId;
    if (toMinor <= 0 || objectId === null) throw new Error(`Campaign ${row.id}: no budget to set.`);
    await guard(hold);
    if (toMinor > Number(row.budgetMinor)) {
      await checkSpend({ ...row, budgetMinor: BigInt(toMinor) }, now(), 'blocked');
    }
    if (row.budgetType === 'lifetime' && row.metaCampaignId !== null) {
      const spent = (await readResults([row.id], ['campaign'], {})).get(row.metaCampaignId)?.spent;
      if (spent !== undefined && toMinor <= spent) {
        throw new Stop('blocked', {
          code: 'meta_budget_too_low',
          message: `This campaign has already spent ${moneyText(money(spent))} of its total budget.`,
          nextStep: 'Choose a total budget above that, or pause the campaign.',
        });
      }
    }
    await guard(hold);
    await withMeta((token, client) =>
      setObjectBudget(client, token, row.adAccountExternalId, objectId, {
        type: row.budgetType,
        amountMinor: toMinor,
      }),
    );
    await db().$transaction(async (tx) => {
      await keep(hold, { ...budgetChanged(row, toMinor, now()), ...NO_CHANGE, ...letGo }, tx);
      await recordActivity(
        'campaign.budget_changed',
        entity(row),
        null,
        { from: money(Number(row.budgetMinor)), to: money(toMinor) },
        tx,
      );
    });
  }

  const pauseReasonOf = (row: CampaignRow) =>
    row.holdKind === 'monthly_limit' ? ('monthly_limit' as const) : ('person' as const);

  /** Saves why it did not work. A resume that may have switched the campaign on pauses it again first. */
  async function giveUp(hold: Hold, kind: 'resume' | 'budget', problem: Problem, error: unknown) {
    const row = await current(hold);
    let { nextStep } = problem;
    let data = {};
    if (kind === 'resume' && row.metaState === 'active' && row.metaCampaignId !== null) {
      const off = await setStatus(row, row.metaCampaignId, 'PAUSED').then(
        () => true,
        () => false,
      );
      if (off) {
        data = {
          metaState: 'paused',
          // It ran while it was on hold here (switched on in Ads Manager, or a pause that never arrived).
          ...(row.status === 'active'
            ? { status: 'paused', pausedAt: now(), pausedReason: pauseReasonOf(row) }
            : {}),
        };
      } else {
        // Perhaps on: shown as running, so it can be paused and counts for the limit. The sync finds out.
        data = {
          status: 'active',
          ...(row.status === 'active' ? {} : { runningSince: now() }),
          pausedAt: null,
          pausedReason: null,
        };
        nextStep = `Check in Ads Manager that the campaign is off. ${nextStep}`;
      }
    }
    await db().$transaction(async (tx) => {
      await keep(
        hold,
        {
          ...data,
          changeStatus: 'failed',
          changeMessage: problem.message.slice(0, 1000),
          changeNextStep: nextStep.slice(0, 500),
          ...letGo,
        },
        tx,
      );
      await failed(tx, row, kind, { ...problem, nextStep }, error);
    });
  }

  return {
    async pause({ jobId, again, willRetry, logger }) {
      const rows = await db().campaign.findMany({
        where: { jobId, ...(again ? {} : { changeKind: 'pause', changeStatus: 'in_progress' }) },
        include: CAMPAIGN_INCLUDE,
      });
      let retry: unknown;
      let paused = 0;
      let lost = 0;
      for (const row of rows) {
        try {
          await pauseOne(row, jobId, again);
          paused += 1;
        } catch (error) {
          const outward = metaCallError(error);
          if (isRetryable(error) && willRetry(outward)) {
            retry ??= outward;
            continue;
          }
          lost += 1;
          const problem = changeProblem('pause', error);
          logger.warn({ campaignId: row.id, problem: problem.code }, 'campaign not paused');
          await db().$transaction(async (tx) => {
            const kept = await tx.campaign.updateMany({
              where: { id: row.id, jobId },
              data: {
                changeKind: 'pause',
                changeStatus: 'failed',
                changePauseReason: row.changePauseReason,
                changeMessage: problem.message.slice(0, 1000),
                changeNextStep: problem.nextStep.slice(0, 500),
                // Until we know better it counts as on.
                ...(row.metaCampaignId === null ? {} : { metaState: 'active' as const }),
              },
            });
            if (kept.count === 1) await failed(tx, row, 'pause', problem, error);
          });
          // A fault of ours must reach the error reporter, after the other campaigns had their turn.
          if (problem.code === 'internal' && !(error instanceof AppError)) retry ??= error;
        }
      }
      if (retry !== undefined) throw retry as Error;
      return { paused, failed: lost };
    },

    async change(run) {
      const hold = await take(
        run.jobId,
        { changeStatus: 'in_progress', changeKind: { in: ['resume', 'budget'] } },
        metaCampaignChangeJob,
      );
      if ('outcome' in hold) return hold;
      const kind = (await current(hold)).changeKind === 'resume' ? 'resume' : 'budget';
      try {
        await (kind === 'resume' ? resume(hold) : budget(hold));
        return { outcome: 'done' };
      } catch (error) {
        if (error instanceof Superseded) return { outcome: 'not_current' };
        try {
          const outward = metaCallError(error);
          if (!(error instanceof Stop) && isRetryable(error) && run.willRetry(outward)) {
            await keep(hold, letGo);
            throw outward;
          }
          const problem = error instanceof Stop ? error.problem : changeProblem(kind, error);
          run.logger.warn(
            { campaignId: hold.id, kind, problem: problem.code },
            'campaign not changed',
          );
          await giveUp(hold, kind, problem, error);
          if (problem.code === 'internal') throw error;
          return { outcome: 'failed' };
        } catch (second) {
          if (second instanceof Superseded) return { outcome: 'not_current' };
          throw second;
        }
      }
    },
  };
}
