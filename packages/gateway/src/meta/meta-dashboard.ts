/**
 * The Meta Ads dashboard (Week 3 plan day 21; V1 plan 3.1; D31). Contract, with what each number means:
 * packages/contracts/src/shared/meta-dashboard.ts. Read only from our own tables, never from Meta.
 *
 * - The numbers of a period are the `campaign` rows of ad_metrics_daily, added up by the database: per
 *   currency and day (totals, both periods at once), and per campaign. The month is the whole ad account's.
 * - Nothing is converted: every sum is per currency.
 * - People cannot be added up over days, so reach and frequency are given for an average day on which the
 *   ads were shown.
 */
import {
  META_DASHBOARD_LIMITS,
  META_DASHBOARD_METRICS,
  type MetaDashboard,
  type MetaDashboardCampaign,
  type MetaDashboardCurrency,
  type MetaDashboardQuery,
  type MetaMetrics,
  type MetaMetricsChange,
  type MetaPace,
  type Money,
} from '@marketing-os/contracts';
import { getContext, zonedParts } from '@marketing-os/core';
import type { Campaign } from '@marketing-os/db';
import { readMonthlyLimit, readMonthlyLimitAlerts } from '../ad-guardrails.js';
import {
  DEFAULT_FATIGUE_WARNING,
  FATIGUE_WARNING_SETTING,
  fatigueWarningSchema,
  readSetting,
} from '../settings.js';
import {
  dateOf,
  dayIn,
  daysBefore,
  readMonthSpend,
  spentMinor,
  textOf,
  type AdAccountRef,
} from './ad-metrics.js';
import { adAccountDetailsSchema } from './views.js';

const DAY_MS = 86_400_000;
const WEEK = 7;
/** Spend this far from an even spend, in percent, is slow or fast. */
const PACE_MARGIN = 20;
/** The frequency is asked every night: one missed night is no reason to hide it. */
const FREQUENCY_OLD_DAYS = 2;

export interface Period {
  from: string;
  to: string;
}
export const daysOf = ({ from, to }: Period): number =>
  (dateOf(to).getTime() - dateOf(from).getTime()) / DAY_MS + 1;
/** As long, right before. */
export function periodBefore(period: Period): Period {
  const to = daysBefore(period.from, 1);
  return { from: daysBefore(to, daysOf(period) - 1), to };
}

// ---- Adding up ------------------------------------------------------------------------------------------------

/** Sums over campaigns and days; `days`: on which the ads were shown. */
export interface Sums {
  spend: number;
  impressions: number;
  reach: number;
  /** Link clicks. */
  clicks: number;
  allClicks: number;
  leads: number;
  days: number;
}
export const NOTHING: Readonly<Sums> = {
  spend: 0,
  impressions: 0,
  reach: 0,
  clicks: 0,
  allClicks: 0,
  leads: 0,
  days: 0,
};
const added = (a: Sums, b: Sums): Sums => ({
  spend: a.spend + b.spend,
  impressions: a.impressions + b.impressions,
  reach: a.reach + b.reach,
  clicks: a.clicks + b.clicks,
  allClicks: a.allClicks + b.allClicks,
  leads: a.leads + b.leads,
  days: a.days + b.days,
});

const SUM = {
  spendMinor: true,
  impressions: true,
  reach: true,
  clicks: true,
  linkClicks: true,
  leads: true,
} as const;
function sumsOf(
  sum: {
    spendMinor: bigint | null;
    impressions: bigint | null;
    reach: bigint | null;
    clicks: bigint | null;
    linkClicks: bigint | null;
    leads: number | null;
  },
  days?: number,
): Sums {
  const impressions = Number(sum.impressions ?? 0n);
  return {
    spend: Number(sum.spendMinor ?? 0n),
    impressions,
    reach: Number(sum.reach ?? 0n),
    clicks: Number(sum.linkClicks ?? 0n),
    allClicks: Number(sum.clicks ?? 0n),
    leads: sum.leads ?? 0,
    days: days ?? (impressions > 0 ? 1 : 0),
  };
}

const rounded = (value: number, digits: number) => Number(value.toFixed(digits));
const ratio = (a: number, b: number, digits = 2) => (b === 0 ? null : rounded(a / b, digits));

export function metricsOf(sums: Sums, currency: string): MetaMetrics {
  const money = (amountMinor: number): Money => ({ amountMinor, currency });
  const { spend, impressions, reach, clicks, allClicks, leads, days } = sums;
  return {
    spent: money(spend),
    impressions,
    dailyReach: days === 0 ? 0 : Math.round(reach / days),
    dailyFrequency: ratio(impressions, reach),
    clicks,
    allClicks,
    ctr: ratio(clicks * 100, impressions),
    cpm: impressions === 0 ? null : money(Math.round((spend * 1000) / impressions)),
    leads,
    costPerLead: leads === 0 ? null : money(Math.round(spend / leads)),
  };
}

const plain = (value: Money | number | null): number | null =>
  value === null ? null : typeof value === 'number' ? value : value.amountMinor;

/** In percent of what it was, one decimal; null when it was nothing or unknown. */
export function changeOf(now: MetaMetrics, before: MetaMetrics): MetaMetricsChange {
  return Object.fromEntries(
    META_DASHBOARD_METRICS.map((metric) => {
      const [a, b] = [plain(now[metric]), plain(before[metric])];
      return [metric, a === null || b === null || b === 0 ? null : rounded(((a - b) * 100) / b, 1)];
    }),
  ) as MetaMetricsChange;
}

// ---- Reading --------------------------------------------------------------------------------------------------

const between = ({ from, to }: Period) => ({ gte: dateOf(from), lte: dateOf(to) });

/** Currency → day → that day's numbers, over all campaigns. */
export async function numbersByDay(period: Period): Promise<Map<string, Map<string, Sums>>> {
  const groups = await getContext().db.adMetricsDaily.groupBy({
    by: ['currency', 'date'],
    where: { level: 'campaign', date: between(period) },
    _sum: SUM,
  });
  const currencies = new Map<string, Map<string, Sums>>();
  for (const { currency, date, _sum } of groups) {
    const days = currencies.get(currency) ?? new Map<string, Sums>();
    days.set(textOf(date), sumsOf(_sum));
    currencies.set(currency, days);
  }
  return currencies;
}

export function totalOf(days: ReadonlyMap<string, Sums> | undefined, period: Period): Sums {
  let total: Sums = NOTHING;
  for (const [day, sums] of days ?? []) {
    if (day >= period.from && day <= period.to) total = added(total, sums);
  }
  return total;
}

/** Campaign → its numbers. No period: since it started. */
export async function numbersByCampaign(
  period: Period | null,
  campaignIds?: readonly string[],
): Promise<Map<string, Sums>> {
  if (campaignIds?.length === 0) return new Map();
  const groups = await getContext().db.adMetricsDaily.groupBy({
    by: ['campaignId'],
    where: {
      level: 'campaign',
      ...(campaignIds === undefined ? {} : { campaignId: { in: [...campaignIds] } }),
      ...(period === null ? {} : { date: between(period) }),
    },
    _sum: SUM,
    _count: { _all: true },
  });
  return new Map(
    groups.flatMap(({ campaignId, _sum, _count }): [string, Sums][] =>
      campaignId === null ? [] : [[campaignId, sumsOf(_sum, _count._all)]],
    ),
  );
}

const CAMPAIGN_SELECT = {
  id: true,
  name: true,
  status: true,
  adAccountExternalId: true,
  adAccountName: true,
  currency: true,
  timezone: true,
  budgetMinor: true,
  budgetType: true,
  startsAt: true,
  endsAt: true,
  activatedAt: true,
  frequencyLast7Days: true,
  frequencyUntil: true,
} as const;
export type DashboardCampaign = Pick<Campaign, keyof typeof CAMPAIGN_SELECT>;

/** These campaigns, and the ones that run now. */
export const campaignsWith = (ids: readonly string[]): Promise<DashboardCampaign[]> =>
  getContext().db.campaign.findMany({
    where: { OR: [{ id: { in: [...ids] } }, { status: 'active' }] },
    select: CAMPAIGN_SELECT,
    orderBy: { id: 'desc' },
  });

// ---- Pacing ---------------------------------------------------------------------------------------------------

function paceOf(spent: number, expected: number): MetaPace {
  if (spent * 100 < (100 - PACE_MARGIN) * expected) return 'slow';
  return spent * 100 > (100 + PACE_MARGIN) * expected ? 'fast' : 'on_track';
}

/** Null before the first full day: a few hours say nothing. `asOf`: when the spend was read. */
export function pacingOf(
  row: DashboardCampaign,
  spent: number,
  asOf: Date,
): MetaDashboardCampaign['pacing'] {
  const { activatedAt, startsAt, endsAt, currency, budgetType } = row;
  if (row.status !== 'active' || activatedAt === null) return null;
  const start = Math.max(activatedAt.getTime(), startsAt?.getTime() ?? 0);
  const passed = Math.min(asOf.getTime(), endsAt?.getTime() ?? Infinity) - start;
  if (passed < DAY_MS) return null;
  const budget = Number(row.budgetMinor);
  if (budgetType === 'lifetime' && endsAt === null) return null;
  const parts = budgetType === 'daily' ? DAY_MS : (endsAt?.getTime() ?? 0) - start;
  const expected = Math.round((budget * passed) / parts);
  if (expected === 0) return null;
  const money = (amountMinor: number): Money => ({ amountMinor, currency });
  return {
    budget: money(budget),
    budgetType,
    spent: money(spent),
    expected: money(expected),
    percent: Math.floor((spent * 100) / expected),
    pace: paceOf(spent, expected),
  };
}

type AdAccountView = MetaDashboard['adAccounts'][number];

async function monthOf(account: AdAccountRef, now: Date): Promise<AdAccountView['month']> {
  const { adAccountExternalId, currency, timezone } = account;
  const { db } = getContext();
  const [actual, stored, alerts] = await Promise.all([
    readMonthSpend(db, adAccountExternalId, timezone, now),
    readMonthlyLimit(adAccountExternalId),
    readMonthlyLimitAlerts(),
  ]);
  if (actual === null) return null;
  const money = (amountMinor: number): Money => ({ amountMinor, currency });
  const spent = spentMinor(actual);
  const [year = 0, month = 0, day = 1] = actual.day.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  // How much of the last day the numbers cover.
  const read = zonedParts(actual.syncedAt.getTime(), timezone);
  const passed =
    dayIn(actual.syncedAt, timezone) === actual.day
      ? day - 1 + (read.hour * 60 + read.minute) / 1440
      : day;
  // A limit in another currency cannot be compared (nothing is converted): as good as none.
  const limit = stored?.currency === currency ? stored.amountMinor : null;
  const reached = (percent: number) => limit !== null && spent * 100 >= percent * limit;
  const levels = [...alerts.notifyPercents, alerts.pausePercent].filter(reached);
  return {
    month: actual.day.slice(0, 7),
    spent: money(spent),
    limit: limit === null ? null : money(limit),
    percentUsed: limit === null ? null : Math.floor((spent * 100) / limit),
    warningLevel: levels.length === 0 ? null : Math.max(...levels),
    limitReached: reached(alerts.pausePercent),
    percentOfMonth: Math.floor((passed * 100) / daysInMonth),
    pace: limit === null || passed < 1 ? null : paceOf(spent, (limit * passed) / daysInMonth),
    // The first hours of a month would say anything: they count as a day.
    projected: money(Math.round((spent * daysInMonth) / Math.max(1, passed))),
  };
}

/** The ad accounts the business chose, and those of the campaigns shown. */
export async function adAccountsOf(campaigns: readonly DashboardCampaign[], now: Date) {
  const accounts = new Map<string, AdAccountRef & { name: string }>();
  for (const row of campaigns) {
    const { adAccountExternalId, currency, timezone, adAccountName: name } = row;
    accounts.set(adAccountExternalId, { adAccountExternalId, currency, timezone, name });
  }
  const assets = await getContext().db.connectedAsset.findMany({
    where: { kind: 'ad_account', currency: { not: null } },
    select: { externalId: true, name: true, currency: true, details: true, selected: true },
    orderBy: { name: 'asc' },
  });
  for (const { externalId, name, currency, details, selected } of assets) {
    if (currency === null || (!selected && !accounts.has(externalId))) continue;
    const timezone =
      accounts.get(externalId)?.timezone ?? adAccountDetailsSchema.parse(details).timezone ?? 'UTC';
    accounts.set(externalId, { adAccountExternalId: externalId, currency, timezone, name });
  }
  return Promise.all(
    [...accounts.values()].map(async (account): Promise<AdAccountView> => ({
      externalId: account.adAccountExternalId,
      name: account.name,
      currency: account.currency,
      timezone: account.timezone,
      month: await monthOf(account, now),
    })),
  );
}

// ---- Seen too often -------------------------------------------------------------------------------------------

export interface Fatigue {
  /** Campaign → frequency over its last 7 full days; missing: not known, or too old to show. */
  frequency: Map<string, number>;
  warnings: Map<string, NonNullable<MetaDashboardCampaign['fatigue']>>;
}

/**
 * The warning of a running campaign: seen more often than the setting says in 7 full days, and clicked less
 * by at least the setting's percent than in the 7 days before. Both weeks end where the frequency ends.
 */
export async function readFatigue(
  campaigns: readonly DashboardCampaign[],
  now: Date,
): Promise<Fatigue> {
  const rule =
    (await readSetting(FATIGUE_WARNING_SETTING, fatigueWarningSchema)) ?? DEFAULT_FATIGUE_WARNING;
  const result: Fatigue = { frequency: new Map(), warnings: new Map() };
  /** The week's last day → the campaigns that may need the warning. */
  const check = new Map<string, string[]>();
  for (const row of campaigns) {
    if (row.frequencyLast7Days === null || row.frequencyUntil === null) continue;
    const until = textOf(row.frequencyUntil);
    if (until < daysBefore(dayIn(now, row.timezone), FREQUENCY_OLD_DAYS)) continue;
    const frequency = Number(row.frequencyLast7Days);
    result.frequency.set(row.id, rounded(frequency, 2));
    if (row.status === 'active' && frequency > rule.frequencyAbove) {
      check.set(until, [...(check.get(until) ?? []), row.id]);
    }
  }
  for (const [until, ids] of check) {
    const week = { from: daysBefore(until, WEEK - 1), to: until };
    const [last, before] = await Promise.all([
      numbersByCampaign(week, ids),
      numbersByCampaign(periodBefore(week), ids),
    ]);
    for (const id of ids) {
      const [a, b] = [last.get(id) ?? NOTHING, before.get(id) ?? NOTHING];
      if (a.impressions === 0 || b.clicks === 0) continue;
      const [ctr, previousCtr] = [a.clicks / a.impressions, b.clicks / b.impressions];
      const drop = ((previousCtr - ctr) * 100) / previousCtr;
      if (rounded(drop, 6) < rule.ctrDropPercent) continue;
      const frequency = result.frequency.get(id) ?? 0;
      const percent = rounded(drop, 1);
      result.warnings.set(id, {
        frequency,
        ctr: rounded(ctr * 100, 2),
        previousCtr: rounded(previousCtr * 100, 2),
        ctrDropPercent: percent,
        message: `People have seen this ad ${String(frequency)} times each in the last 7 days, and they click ${String(percent)} % less than the week before.`,
        nextStep: 'Try a new image or text, or show the ad to more people.',
      });
    }
  }
  return result;
}

// ---- Best and worst -------------------------------------------------------------------------------------------

export function bestAndWorst(
  rows: readonly { row: DashboardCampaign; sums: Sums }[],
  currency: string,
): Pick<MetaDashboardCurrency, 'best' | 'worst' | 'bestWorstNote'> {
  const least = META_DASHBOARD_LIMITS.bestWorstMinLeads;
  const ranked = rows
    .filter(({ sums }) => sums.leads >= least)
    // Without rounding; for the same price, more leads is better.
    .sort(
      (a, b) =>
        a.sums.spend / a.sums.leads - b.sums.spend / b.sums.leads || b.sums.leads - a.sums.leads,
    )
    .map(({ row, sums }) => ({
      campaignId: row.id,
      name: row.name,
      leads: sums.leads,
      costPerLead: { amountMinor: Math.round(sums.spend / sums.leads), currency },
    }));
  const best = ranked[0] ?? null;
  const worst = ranked.length > 1 ? (ranked.at(-1) ?? null) : null;
  return {
    best,
    worst,
    bestWorstNote:
      best === null
        ? `No campaign has ${String(least)} leads in this period yet, so it is too early to name the best and the worst.`
        : worst === null
          ? `Only one campaign has at least ${String(least)} leads in this period, so there is nothing to compare it with yet.`
          : null,
  };
}

// ---- The dashboard --------------------------------------------------------------------------------------------

/** Without days: the last 30, today (where the business is) included. */
async function periodOf({ from, to }: MetaDashboardQuery, now: Date): Promise<Period> {
  if (from !== undefined && to !== undefined) return { from, to };
  const business = await getContext().db.business.findFirst({ select: { timezone: true } });
  const today = dayIn(now, business?.timezone ?? 'Asia/Kolkata');
  return { from: daysBefore(today, META_DASHBOARD_LIMITS.defaultDays - 1), to: today };
}

/** The newest leads as the inbox shows them, without phone, email and answers. */
async function latestLeads(): Promise<MetaDashboard['latestLeads']> {
  const { db } = getContext();
  const leads = await db.metaLead.findMany({
    select: {
      id: true,
      submittedAt: true,
      receivedAt: true,
      contactOutcome: true,
      metaCampaignId: true,
      contact: { select: { id: true, name: true } },
      form: { select: { name: true } },
    },
    orderBy: { id: 'desc' },
    take: META_DASHBOARD_LIMITS.latestLeads,
  });
  const metaIds = [...new Set(leads.flatMap((lead) => lead.metaCampaignId ?? []))];
  const campaigns = await db.campaign.findMany({
    where: { metaCampaignId: { in: metaIds } },
    select: { id: true, name: true, metaCampaignId: true },
  });
  const byMetaId = new Map(campaigns.map((c) => [c.metaCampaignId, { id: c.id, name: c.name }]));
  return leads.map(({ metaCampaignId, form, submittedAt, receivedAt, ...lead }) => ({
    ...lead,
    submittedAt: submittedAt.toISOString(),
    receivedAt: receivedAt.toISOString(),
    campaign: metaCampaignId === null ? null : (byMetaId.get(metaCampaignId) ?? null),
    formName: form?.name ?? null,
  }));
}

export async function readMetaDashboard(
  query: MetaDashboardQuery,
  now: Date,
): Promise<MetaDashboard> {
  const period = await periodOf(query, now);
  const previousPeriod = periodBefore(period);
  const [byDay, byCampaign, latest, synced] = await Promise.all([
    numbersByDay({ from: previousPeriod.from, to: period.to }),
    numbersByCampaign(period),
    latestLeads(),
    getContext().db.adMetricsDaily.aggregate({
      where: { level: 'account' },
      _max: { syncedAt: true },
    }),
  ]);
  const campaigns = await campaignsWith([...byCampaign.keys()]);
  const running = campaigns.filter((row) => row.status === 'active').map((row) => row.id);
  const [sinceStart, fatigue, adAccounts] = await Promise.all([
    numbersByCampaign(null, running),
    readFatigue(campaigns, now),
    adAccountsOf(campaigns, now),
  ]);
  const syncedAt = synced._max.syncedAt;

  const inCurrency = Map.groupBy(campaigns, (row) => row.currency);
  // A currency only the period before has numbers in is shown too: its spend went to nothing.
  const codes = [...new Set([...inCurrency.keys(), ...byDay.keys()])];
  const used = (code: string) => inCurrency.get(code)?.length ?? 0;
  codes.sort((a, b) => used(b) - used(a) || a.localeCompare(b));

  const currencies = codes.map((currency): MetaDashboardCurrency => {
    const days = byDay.get(currency);
    const totals = metricsOf(totalOf(days, period), currency);
    const previous = metricsOf(totalOf(days, previousPeriod), currency);
    const rows = (inCurrency.get(currency) ?? [])
      .map((row) => ({ row, sums: byCampaign.get(row.id) ?? NOTHING }))
      .sort((a, b) => b.sums.spend - a.sums.spend);
    const shown = rows.slice(0, META_DASHBOARD_LIMITS.campaignsMax);
    return {
      currency,
      totals,
      previous,
      change: changeOf(totals, previous),
      byDay: Array.from({ length: daysOf(period) }, (_, i) => {
        const date = daysBefore(period.from, -i);
        const { spent, impressions, clicks, allClicks, leads, costPerLead } = metricsOf(
          days?.get(date) ?? NOTHING,
          currency,
        );
        return { date, spent, impressions, clicks, allClicks, leads, costPerLead };
      }),
      campaigns: shown.map(({ row, sums }) => ({
        ...metricsOf(sums, currency),
        campaignId: row.id,
        name: row.name,
        status: row.status,
        adAccountExternalId: row.adAccountExternalId,
        pacing: pacingOf(row, (sinceStart.get(row.id) ?? NOTHING).spend, syncedAt ?? now),
        frequencyLast7Days: fatigue.frequency.get(row.id) ?? null,
        fatigue: fatigue.warnings.get(row.id) ?? null,
      })),
      moreCampaigns: rows.length - shown.length,
      ...bestAndWorst(rows, currency),
    };
  });
  return {
    period,
    previousPeriod,
    syncedAt: syncedAt?.toISOString() ?? null,
    currencies,
    adAccounts,
    latestLeads: latest,
  };
}
