/**
 * Meta's numbers in `ad_metrics_daily` (day 20, D30): written by the syncs and the last checks, read by the
 * monthly limit, the campaign list and the spend limit. A day is a day of the ad account (its timezone).
 */
import type { CampaignResults, Money } from '@marketing-os/contracts';
import { readInsights, type InsightsRow } from '@marketing-os/connector-meta';
import { getContext, zonedParts } from '@marketing-os/core';
import type { AdMetricsLevel, TenantTransaction } from '@marketing-os/db';
import type { ActualSpend } from '../ad-spend.js';
import type { MetaConnections } from './connections.js';

const DAY_MS = 86_400_000;
type Reader = Pick<TenantTransaction, 'adMetricsDaily'>;

export interface AdAccountRef {
  adAccountExternalId: string;
  currency: string;
  timezone: string;
}

/** `2027-01-14` where the ad account is. */
export function dayIn(at: Date, timezone: string): string {
  const { year, month, day } = zonedParts(at.getTime(), timezone);
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}
/** A day as the database holds it (a date has no time). */
export const dateOf = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
export const textOf = (date: Date): string => date.toISOString().slice(0, 10);
export const daysBefore = (day: string, days: number): string =>
  textOf(new Date(dateOf(day).getTime() - days * DAY_MS));
const monthStart = (day: string): string => `${day.slice(0, 7)}-01`;

// ---- The month's spend ----------------------------------------------------------------------------------

/** The month that runs, from the last sync; null: no numbers of it yet. */
export async function readMonthSpend(
  db: Reader,
  adAccountExternalId: string,
  timezone: string,
  now: Date,
): Promise<(ActualSpend & { syncedAt: Date }) | null> {
  const today = dayIn(now, timezone);
  const rows = await db.adMetricsDaily.findMany({
    where: {
      adAccountExternalId,
      level: 'account',
      date: { gte: dateOf(monthStart(today)), lte: dateOf(today) },
    },
    select: { date: true, spendMinor: true, syncedAt: true },
    orderBy: { date: 'asc' },
  });
  const last = rows.at(-1);
  if (last === undefined) return null;
  return {
    day: textOf(last.date),
    beforeMinor: rows.slice(0, -1).reduce((sum, row) => sum + Number(row.spendMinor), 0),
    onDayMinor: Number(last.spendMinor),
    syncedAt: last.syncedAt,
  };
}
export const spentMinor = (actual: ActualSpend | null): number =>
  actual === null ? 0 : actual.beforeMinor + actual.onDayMinor;

// ---- Writing --------------------------------------------------------------------------------------------

/** The same day again updates its row, never adds one. `campaignOf`: Meta's campaign ID → ours. */
export async function saveInsights(
  account: AdAccountRef,
  level: AdMetricsLevel,
  rows: readonly InsightsRow[],
  at: Date,
  campaignOf: ReadonlyMap<string, string> = new Map(),
): Promise<number> {
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();
  let saved = 0;
  for (const row of rows) {
    const campaignId = row.campaignId === null ? null : (campaignOf.get(row.campaignId) ?? null);
    if (level !== 'account' && campaignId === null) continue;
    const key = { businessId, level, metaObjectId: row.objectId, date: dateOf(row.date) };
    const numbers = {
      adAccountExternalId: account.adAccountExternalId,
      campaignId,
      currency: account.currency,
      spendMinor: BigInt(row.spendMinor),
      impressions: BigInt(row.impressions),
      reach: BigInt(row.reach),
      clicks: BigInt(row.clicks),
      linkClicks: BigInt(row.linkClicks),
      leads: row.leads,
      ctr: row.ctr,
      cpmMinor: BigInt(row.cpmMinor),
      frequency: row.frequency,
      syncedAt: at,
    };
    await ctx.db.adMetricsDaily.upsert({
      where: { businessId_level_metaObjectId_date: key },
      create: { ...key, ...numbers },
      update: numbers,
    });
    saved += 1;
  }
  return saved;
}

/** Days saved before day 22 have no link clicks yet: the first of them; null: every day has them. */
export async function firstDayWithoutLinkClicks(
  campaignIds: readonly string[],
): Promise<string | null> {
  const { _min } = await getContext().db.adMetricsDaily.aggregate({
    where: { campaignId: { in: [...campaignIds] }, linkClicks: null },
    _min: { date: true },
  });
  return _min.date === null ? null : textOf(_min.date);
}

/** After those days were read again: what Meta no longer lists had none, so it is not asked for every night. */
export async function closeLinkClicks(
  campaignIds: readonly string[],
  since: string,
): Promise<void> {
  await getContext().db.adMetricsDaily.updateMany({
    where: { campaignId: { in: [...campaignIds] }, linkClicks: null, date: { gte: dateOf(since) } },
    data: { linkClicks: 0n },
  });
}

/** What the whole ad account spent this month, asked of Meta now: one call. */
export async function refreshAccountSpend(
  withMeta: MetaConnections['withMeta'],
  account: AdAccountRef,
  now: Date,
): Promise<void> {
  const { adAccountExternalId, currency, timezone } = account;
  const until = dayIn(now, timezone);
  const since = monthStart(until);
  const rows = await withMeta((token, client) =>
    readInsights(client, token, adAccountExternalId, { level: 'account', since, until, currency }),
  );
  await saveInsights(account, 'account', rows, now);
  // Meta leaves out days without spend. They are known too; a day that has a row keeps it.
  const businessId = getContext().requireBusinessId();
  const days = Array.from({ length: Number(until.slice(8)) }, (_, i) => daysBefore(until, i));
  await getContext().db.adMetricsDaily.createMany({
    data: days.map((day) => ({
      businessId,
      level: 'account' as const,
      metaObjectId: adAccountExternalId,
      date: dateOf(day),
      adAccountExternalId,
      currency,
      spendMinor: 0n,
      impressions: 0n,
      reach: 0n,
      clicks: 0n,
      linkClicks: 0n,
      leads: 0,
      ctr: 0,
      cpmMinor: 0n,
      frequency: 0,
      syncedAt: now,
    })),
    skipDuplicates: true,
  });
}

/**
 * How often one person saw each campaign in the 7 full days before `today`: one call for all of them. Only
 * Meta can say it, because people cannot be added up from the days. A campaign Meta leaves out was not shown.
 */
export async function saveFrequency(
  withMeta: MetaConnections['withMeta'],
  account: AdAccountRef,
  ours: ReadonlyMap<string, string>,
  today: string,
): Promise<void> {
  const until = daysBefore(today, 1);
  const rows = await withMeta((token, client) =>
    readInsights(client, token, account.adAccountExternalId, {
      level: 'campaign',
      since: daysBefore(today, 7),
      until,
      currency: account.currency,
      campaignIds: [...ours.keys()],
      wholePeriod: true,
    }),
  );
  const found = new Map(rows.map((row) => [row.objectId, row.frequency]));
  for (const [metaId, id] of ours) {
    // `updatedAt` stays: this is no change of the campaign, and the status sync compares with it.
    const row = await getContext().db.campaign.findFirst({
      where: { id },
      select: { updatedAt: true },
    });
    if (row === null) continue;
    await getContext().db.campaign.updateMany({
      where: { id, updatedAt: row.updatedAt },
      data: {
        frequencyLast7Days: found.get(metaId) ?? 0,
        frequencyUntil: dateOf(until),
        updatedAt: row.updatedAt,
      },
    });
  }
}

// ---- Results for the campaign list ----------------------------------------------------------------------

export interface ResultDays {
  from?: string | undefined;
  to?: string | undefined;
}
interface Numbers {
  spent: number;
  leads: number;
  syncedAt: Date | null;
}

/** Spend and leads per Meta object of these campaigns. */
export async function readResults(
  campaignIds: readonly string[],
  levels: readonly AdMetricsLevel[],
  { from, to }: ResultDays,
): Promise<Map<string, Numbers>> {
  const groups = await getContext().db.adMetricsDaily.groupBy({
    by: ['metaObjectId'],
    where: {
      campaignId: { in: [...campaignIds] },
      level: { in: [...levels] },
      ...(from === undefined && to === undefined
        ? {}
        : {
            date: {
              ...(from === undefined ? {} : { gte: dateOf(from) }),
              ...(to === undefined ? {} : { lte: dateOf(to) }),
            },
          }),
    },
    _sum: { spendMinor: true, leads: true },
    _max: { syncedAt: true },
  });
  return new Map(
    groups.map((group) => [
      group.metaObjectId,
      {
        spent: Number(group._sum.spendMinor ?? 0n),
        leads: group._sum.leads ?? 0,
        syncedAt: group._max.syncedAt,
      },
    ]),
  );
}

export function resultsView(numbers: Numbers | undefined, currency: string): CampaignResults {
  const money = (amountMinor: number): Money => ({ amountMinor, currency });
  const { spent, leads, syncedAt } = numbers ?? { spent: 0, leads: 0, syncedAt: null };
  return {
    spent: money(spent),
    leads,
    costPerLead: leads === 0 ? null : money(Math.round(spent / leads)),
    syncedAt: syncedAt?.toISOString() ?? null,
  };
}
