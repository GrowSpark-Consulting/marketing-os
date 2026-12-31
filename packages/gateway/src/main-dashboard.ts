/**
 * The main dashboard (V1 plan 3.5, 3.6; Week 8; D45, D46). Contract: contracts shared/main-dashboard.ts; what each number
 * means: docs/metrics.md. Read only from our own daily numbers: `business_metrics_daily` (leads, customers and what the
 * modules report) and `ad_metrics_daily` (Meta). The caller refreshes the first before reading.
 *
 * Everything is added up per currency; nothing is converted.
 */
import {
  changePercent,
  costPer,
  MAIN_DASHBOARD_LIMITS,
  METRIC_MODULES,
  METRICS,
  MODULE_METRICS,
  moduleMetricOf,
  percentOf,
  type ComparedCount,
  type ComparedMoney,
  type DashboardMetaBlock,
  type DashboardModuleBlock,
  type DashboardMoney,
  type FunnelStep,
  type LeadFunnelRow,
  type LeadsSeries,
  type MainDashboard,
  type MainDashboardQuery,
  type MetricModule,
  type TouchSource,
} from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import { dateOf, dayIn, daysBefore, textOf } from './meta/ad-metrics.js';
import {
  adAccountsOf,
  bestAndWorst,
  campaignsWith,
  daysOf,
  numbersByCampaign,
  numbersByDay,
  periodBefore,
  totalOf,
  type DashboardCampaign,
  type Period,
  type Sums,
} from './meta/meta-dashboard.js';
import { appPath } from './notifications.js';

const TOUCH_LABELS: Readonly<Record<TouchSource, string>> = {
  meta_lead_ad: 'Facebook and Instagram ads',
  website_form: 'Website form',
  whatsapp: 'WhatsApp',
  email: 'Email',
  manual: 'Added by hand',
  import: 'Imported contacts',
};
const UNKNOWN_SOURCE = 'Not known';

const MODULE_NEXT_STEPS: Readonly<Record<MetricModule, string>> = {
  website:
    'Publish your website to see visitors, forms and what people search for. This part of Marketing OS is on its way.',
  messaging:
    'Connect WhatsApp or email to answer leads and see who replies. This part of Marketing OS is on its way.',
  social:
    'Plan posts for Facebook and Instagram to see who they reach. This part of Marketing OS is on its way.',
};

const count = (value: number, previous: number): ComparedCount => ({
  value,
  previous,
  change: changePercent(value, previous),
});
const money = (currency: string, value: number | null, previous: number | null): ComparedMoney => ({
  value: value === null ? null : { amountMinor: value, currency },
  previous: previous === null ? null : { amountMinor: previous, currency },
  change: changePercent(value, previous),
});

// ---- Leads and customers ------------------------------------------------------------------------------------

interface ContactRow {
  metric: string;
  source: TouchSource | null;
  campaignId: string | null;
  currency: string | null;
  value: number;
}
const between = ({ from, to }: Period) => ({ gte: dateOf(from), lte: dateOf(to) });

async function contactNumbers(period: Period, metrics: readonly string[]): Promise<ContactRow[]> {
  const rows = await getContext().db.businessMetricDaily.groupBy({
    by: ['metric', 'source', 'campaignId', 'currency'],
    where: { module: 'contacts', metric: { in: [...metrics] }, date: between(period) },
    _sum: { value: true },
  });
  return rows.map(({ _sum, ...row }) => ({ ...row, value: Number(_sum.value ?? 0n) }));
}

const totalValue = (rows: readonly ContactRow[], metric: string) =>
  rows.reduce((sum, row) => (row.metric === metric ? sum + row.value : sum), 0);

/** The names of the rows for this attribution; the other half of the rows is the same people again. */
const namesFor = (attribution: MainDashboardQuery['attribution']) => ({
  contacted: `contacted_${attribution}`,
  customers: `customers_${attribution}`,
  revenue: `revenue_${attribution}`,
});
type Names = ReturnType<typeof namesFor>;

/** Lead → contacted → customer, with the value, of these rows. */
function funnelRow(rows: readonly ContactRow[], names: Names, ownCurrency: string): LeadFunnelRow {
  const leads = totalValue(rows, 'leads');
  const contacted = totalValue(rows, names.contacted);
  const customers = totalValue(rows, names.customers);
  const revenue = new Map<string, number>();
  for (const { metric, currency, value } of rows) {
    if (metric !== names.revenue || currency === null) continue;
    revenue.set(currency, (revenue.get(currency) ?? 0) + value);
  }
  return {
    leads,
    contacted,
    customers,
    revenue: ownFirst([...revenue.keys()], ownCurrency).map((currency) => ({
      amountMinor: revenue.get(currency) ?? 0,
      currency,
    })),
    contactedRate: percentOf(contacted, leads),
    customerRate: percentOf(customers, leads),
  };
}

const currencyOrder = (own: string) => (a: string, b: string) =>
  Number(b === own) - Number(a === own) || a.localeCompare(b);
const ownFirst = (currencies: readonly string[], own: string) =>
  [...new Set(currencies)].sort(currencyOrder(own));

/** The most leads first, then customers. */
const mostLeads = (a: LeadFunnelRow, b: LeadFunnelRow) =>
  b.leads - a.leads || b.customers - a.customers;

// ---- Leads over time ----------------------------------------------------------------------------------------

/** One day each up to 31 days, weeks (from Monday) up to 26 weeks, then calendar months. */
export function bucketsOf(period: Period): { unit: 'day' | 'week' | 'month'; buckets: Period[] } {
  const days = daysOf(period);
  const unit = days <= 31 ? 'day' : days <= 26 * 7 ? 'week' : 'month';
  const buckets: Period[] = [];
  for (let from = period.from; from <= period.to;) {
    let to = from;
    if (unit === 'week') to = daysBefore(from, -((7 - dateOf(from).getUTCDay()) % 7));
    if (unit === 'month') {
      const at = dateOf(from);
      to = textOf(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)));
    }
    if (to > period.to) to = period.to;
    buckets.push({ from, to });
    from = daysBefore(to, -1);
  }
  return { unit, buckets };
}

interface LeadDay {
  date: string;
  source: TouchSource | null;
  campaignId: string | null;
  value: number;
}
async function leadsByDay(period: Period): Promise<LeadDay[]> {
  const rows = await getContext().db.businessMetricDaily.findMany({
    where: { module: 'contacts', metric: 'leads', date: between(period) },
    select: { date: true, source: true, campaignId: true, value: true },
  });
  return rows.map((row) => ({ ...row, date: textOf(row.date), value: Number(row.value) }));
}

function leadsOverTime(
  period: Period,
  rows: readonly LeadDay[],
  campaignName: ReadonlyMap<string, string>,
): MainDashboard['leadsOverTime'] {
  const { unit, buckets } = bucketsOf(period);
  const series = new Map<string, LeadsSeries>();
  const add = (key: string, kind: LeadsSeries['kind'], label: string, at: number, n: number) => {
    const one = series.get(key) ?? { key, kind, label, values: buckets.map(() => 0) };
    one.values[at] = (one.values[at] ?? 0) + n;
    series.set(key, one);
  };
  for (const { date, source, campaignId, value } of rows) {
    const at = buckets.findIndex(({ to }) => date <= to);
    if (source !== null) add(source, 'source', TOUCH_LABELS[source], at, value);
    const name = campaignId === null ? undefined : campaignName.get(campaignId);
    if (name !== undefined) add(`campaign:${campaignId ?? ''}`, 'campaign', name, at, value);
  }
  const sum = ({ values }: LeadsSeries) => values.reduce((a, b) => a + b, 0);
  const of = (kind: LeadsSeries['kind']) =>
    [...series.values()].filter((one) => one.kind === kind).sort((a, b) => sum(b) - sum(a));
  return {
    unit,
    buckets,
    series: [...of('source'), ...of('campaign').slice(0, MAIN_DASHBOARD_LIMITS.chartCampaignsMax)],
  };
}

// ---- What the modules report --------------------------------------------------------------------------------

interface ModuleRow {
  module: string;
  metric: string;
  currency: string | null;
  value: number;
}
interface ModuleNumbers {
  /** Module → the keys it ever reported, with their currency. */
  known: Map<string, { metric: string; currency: string | null }[]>;
  now: ModuleRow[];
  before: ModuleRow[];
}
const LATEST_KEYS = METRIC_MODULES.flatMap((module) =>
  Object.keys(MODULE_METRICS[module]).filter((key) => moduleMetricOf(module, key)?.latest === true),
);

async function moduleSums(period: Period): Promise<ModuleRow[]> {
  const { db } = getContext();
  const modules = { in: [...METRIC_MODULES] };
  const [sums, latest] = await Promise.all([
    db.businessMetricDaily.groupBy({
      by: ['module', 'metric', 'currency'],
      where: { module: modules, metric: { notIn: LATEST_KEYS }, date: between(period) },
      _sum: { value: true },
    }),
    // As of the last day that was reported, also when that was before the period.
    db.businessMetricDaily.findMany({
      where: { module: modules, metric: { in: LATEST_KEYS }, date: { lte: dateOf(period.to) } },
      distinct: ['module', 'metric', 'currency'],
      orderBy: { date: 'desc' },
      select: { module: true, metric: true, currency: true, value: true },
    }),
  ]);
  return [
    ...sums.map(({ _sum, ...row }) => ({ ...row, value: Number(_sum.value ?? 0n) })),
    ...latest.map((row) => ({ ...row, value: Number(row.value) })),
  ];
}

async function moduleNumbers(period: Period, previous: Period): Promise<ModuleNumbers> {
  const reported = await getContext().db.businessMetricDaily.groupBy({
    by: ['module', 'metric', 'currency'],
    where: { module: { in: [...METRIC_MODULES] } },
  });
  // Most businesses today: nothing to add up.
  if (reported.length === 0) return { known: new Map(), now: [], before: [] };
  const [now, before] = await Promise.all([moduleSums(period), moduleSums(previous)]);
  return { known: Map.groupBy(reported, (row) => row.module), now, before };
}

function moduleBlocks({ known, now, before }: ModuleNumbers, own: string): DashboardModuleBlock[] {
  return METRIC_MODULES.map((module): DashboardModuleBlock => {
    const keys = known.get(module);
    if (keys === undefined) {
      return {
        module,
        status: 'not_set_up',
        nextStep: MODULE_NEXT_STEPS[module],
        link: null,
        metrics: [],
      };
    }
    const valueOf = (rows: readonly ModuleRow[], metric: string, currency: string | null) =>
      rows.find((r) => r.module === module && r.metric === metric && r.currency === currency)
        ?.value ?? 0;
    return {
      module,
      status: 'ready',
      nextStep: null,
      link: null,
      metrics: Object.entries<{ label: string }>(MODULE_METRICS[module]).flatMap(
        ([key, { label }]) => {
          const currencies = keys.filter((k) => k.metric === key).map((k) => k.currency ?? '');
          return ownFirst(currencies, own).map((code) => {
            const currency = code === '' ? null : code;
            const values = [valueOf(now, key, currency), valueOf(before, key, currency)] as const;
            return currency === null
              ? { key, label, count: count(...values), money: null }
              : { key, label, count: null, money: money(currency, ...values) };
          });
        },
      ),
    };
  });
}

// ---- The funnel ---------------------------------------------------------------------------------------------

interface FunnelInput {
  /** Null: Meta never gave a number. */
  ads: { now: Sums; before: Sums } | null;
  modules: ModuleNumbers;
  leads: ComparedCount;
  contacted: ComparedCount;
  customers: ComparedCount;
}

function funnelOf({ ads, modules, leads, contacted, customers }: FunnelInput): FunnelStep[] {
  /** What the modules report for a step; null while none of them does. */
  const reported = (step: 'reached' | 'engaged' | 'replies') => {
    const belongs = ({ module, metric }: { module: string; metric: string }) =>
      moduleMetricOf(module as MetricModule, metric)?.funnel === step;
    if (![...modules.known.values()].flat().some((row) => belongs(row as ModuleRow))) return null;
    const sum = (rows: readonly ModuleRow[]) =>
      rows.filter(belongs).reduce((total, row) => total + row.value, 0);
    return { now: sum(modules.now), before: sum(modules.before) };
  };
  const together = (
    fromAds: (sums: Sums) => number,
    step: 'reached' | 'engaged',
  ): ComparedCount | null => {
    const more = reported(step);
    if (ads === null && more === null) return null;
    return count(
      (ads === null ? 0 : fromAds(ads.now)) + (more?.now ?? 0),
      (ads === null ? 0 : fromAds(ads.before)) + (more?.before ?? 0),
    );
  };
  const replied = reported('replies');
  const steps: {
    step: FunnelStep['step'];
    label: string;
    n: ComparedCount | null;
    note: string;
  }[] = [
    {
      step: 'reached',
      label: METRICS.reach.label,
      n: together((sums) => sums.reach, 'reached'),
      note: METRICS.reach.meaning,
    },
    {
      step: 'engaged',
      label: 'Visited or engaged',
      n: together((sums) => sums.clicks, 'engaged'),
      note: 'Clicks on your ads, visitors of your website, and likes, comments and shares. One person can be in more than one of them.',
    },
    { step: 'leads', label: METRICS.leads.label, n: leads, note: METRICS.leads.meaning },
    replied === null
      ? {
          step: 'replies',
          label: METRICS.contacted.label,
          n: contacted,
          note: 'Leads your team marked as contacted. Replies are counted here once WhatsApp or email is set up.',
        }
      : {
          step: 'replies',
          label: METRICS.replies.label,
          n: count(replied.now, replied.before),
          note: 'Leads that replied to a message on WhatsApp or by email.',
        },
    {
      step: 'customers',
      label: METRICS.customers_won.label,
      n: customers,
      note: METRICS.customers_won.meaning,
    },
  ];
  return steps.map(({ n, ...step }, i) => {
    const before = steps[i - 1]?.n ?? null;
    return {
      ...step,
      value: n?.value ?? null,
      previous: n?.previous ?? null,
      change: n?.change ?? null,
      ofPrevious: n === null || before === null ? null : percentOf(n.value, before.value),
    };
  });
}

// ---- Meta Ads -----------------------------------------------------------------------------------------------

interface MetaInput {
  businessId: string;
  connected: boolean;
  /** Whether the business ever made a campaign here. */
  anyCampaign: boolean;
  syncedAt: Date | null;
  campaigns: readonly DashboardCampaign[];
  byCampaign: ReadonlyMap<string, Sums>;
  /** Currency → this period and the one before. */
  totals: ReadonlyMap<string, { now: Sums; before: Sums }>;
  now: Date;
}

async function metaBlock(input: MetaInput, own: string): Promise<DashboardMetaBlock> {
  const { businessId, connected, anyCampaign, campaigns, byCampaign, totals, now } = input;
  const status = anyCampaign ? 'ready' : connected ? 'no_campaigns' : 'not_connected';
  const paths = {
    ready: '/ads/dashboard',
    no_campaigns: '/ads',
    not_connected: '/settings/connections',
  };
  const accounts = connected || anyCampaign ? await adAccountsOf(campaigns, now) : [];
  return {
    status,
    link: appPath(businessId, paths[status]),
    syncedAt: input.syncedAt?.toISOString() ?? null,
    currencies: ownFirst([...totals.keys()], own).flatMap((currency) => {
      const sums = totals.get(currency);
      if (sums === undefined) return [];
      const rows = campaigns
        .filter((row) => row.currency === currency)
        .flatMap((row) => {
          const numbers = byCampaign.get(row.id);
          return numbers === undefined ? [] : [{ row, sums: numbers }];
        });
      const { best, worst } = bestAndWorst(rows, currency);
      return [
        {
          currency,
          spend: money(currency, sums.now.spend, sums.before.spend),
          leads: count(sums.now.leads, sums.before.leads),
          costPerLead: money(
            currency,
            costPer(sums.now.spend, sums.now.leads),
            costPer(sums.before.spend, sums.before.leads),
          ),
          best,
          worst,
        },
      ];
    }),
    budgets: accounts
      .toSorted(
        (a, b) => currencyOrder(own)(a.currency, b.currency) || a.name.localeCompare(b.name),
      )
      .flatMap(({ name, month }) =>
        month === null
          ? []
          : [
              {
                adAccountName: name,
                spent: month.spent,
                limit: month.limit,
                percentUsed: month.percentUsed,
              },
            ],
      ),
  };
}

// ---- The dashboard ------------------------------------------------------------------------------------------

function dashboardPeriod(
  { from, to }: { from?: string | undefined; to?: string | undefined },
  timezone: string,
  now: Date,
): Period {
  if (from !== undefined && to !== undefined) return { from, to };
  const today = dayIn(now, timezone);
  return { from: daysBefore(today, MAIN_DASHBOARD_LIMITS.defaultDays - 1), to: today };
}

/** Read `business_metrics_daily` up to date first (MetricsRollups.refresh). */
export async function readMainDashboard(
  query: MainDashboardQuery,
  now: Date,
): Promise<MainDashboard> {
  const ctx = getContext();
  const { db } = ctx;
  const businessId = ctx.requireBusinessId();
  const { attribution } = query;
  const names = namesFor(attribution);
  const wanted = ['leads', ...Object.values(names)];
  const business = await db.business.findFirst({ select: { timezone: true, currency: true } });
  const { timezone, currency: own } = business ?? { timezone: 'Asia/Kolkata', currency: 'INR' };
  const period = dashboardPeriod(query, timezone, now);
  const previousPeriod = periodBefore(period);

  const [rows, rowsBefore, leadDays, modules, adDays, byCampaign, synced, anyCampaign, connection] =
    await Promise.all([
      contactNumbers(period, wanted),
      contactNumbers(previousPeriod, wanted),
      leadsByDay(period),
      moduleNumbers(period, previousPeriod),
      numbersByDay({ from: previousPeriod.from, to: period.to }),
      numbersByCampaign(period),
      db.adMetricsDaily.aggregate({ _max: { syncedAt: true } }),
      db.campaign.findFirst({ select: { id: true } }),
      db.connectedAccount.findFirst({
        where: { provider: 'meta', status: { in: ['active', 'expiring'] } },
        select: { id: true },
      }),
    ]);
  const ids = new Set(byCampaign.keys());
  for (const { campaignId } of [...rows, ...rowsBefore])
    if (campaignId !== null) ids.add(campaignId);
  const campaigns = await campaignsWith([...ids]);

  // Meta, per currency.
  const totals = new Map(
    [...adDays].map(([currency, days]) => [
      currency,
      { now: totalOf(days, period), before: totalOf(days, previousPeriod) },
    ]),
  );
  const syncedAt = synced._max.syncedAt;
  const metaAds = await metaBlock(
    {
      businessId,
      connected: connection !== null,
      anyCampaign: anyCampaign !== null,
      syncedAt,
      campaigns,
      byCampaign,
      totals,
      now,
    },
    own,
  );

  // The headline.
  const compared = (metric: string) =>
    count(totalValue(rows, metric), totalValue(rowsBefore, metric));
  const [leads, contacted, customers] = [
    compared('leads'),
    compared(names.contacted),
    compared(names.customers),
  ];
  const currencyOf = new Map(campaigns.map((row) => [row.id, row.currency]));
  const moneyRows = (code: string) => {
    const spend = totals.get(code);
    const revenue = (from: readonly ContactRow[]) =>
      totalValue(
        from.filter((row) => row.currency === code),
        names.revenue,
      );
    const fromAds = (from: readonly ContactRow[]) =>
      totalValue(
        from.filter((row) => row.campaignId !== null && currencyOf.get(row.campaignId) === code),
        names.customers,
      );
    const [spent, spentBefore] = [spend?.now.spend ?? 0, spend?.before.spend ?? 0];
    const one: DashboardMoney = {
      currency: code,
      spend: money(code, spent, spentBefore),
      costPerLead: money(
        code,
        costPer(spent, spend?.now.leads ?? 0),
        costPer(spentBefore, spend?.before.leads ?? 0),
      ),
      revenue: money(code, revenue(rows), revenue(rowsBefore)),
      costPerCustomer: money(
        code,
        costPer(spent, fromAds(rows)),
        costPer(spentBefore, fromAds(rowsBefore)),
      ),
    };
    return one;
  };
  const revenueCurrencies = [...rows, ...rowsBefore].flatMap((row) => row.currency ?? []);
  const sums = [...totals.values()];
  const everyCurrency = (pick: 'now' | 'before'): Sums =>
    sums.reduce<Sums>(
      (total, one) => ({
        ...total,
        reach: total.reach + one[pick].reach,
        clicks: total.clicks + one[pick].clicks,
      }),
      { spend: 0, impressions: 0, reach: 0, clicks: 0, allClicks: 0, leads: 0, days: 0 },
    );

  // Source and campaign → lead → contacted → customer.
  const bySource = [...Map.groupBy(rows, (row) => row.source)]
    .map(([source, of]) => ({
      source,
      label: source === null ? UNKNOWN_SOURCE : TOUCH_LABELS[source],
      ...funnelRow(of, names, own),
    }))
    .sort((a, b) => mostLeads(a, b) || a.label.localeCompare(b.label));
  const ofCampaign = Map.groupBy(rows, (row) => row.campaignId);
  const campaignRows = campaigns
    .map((row) => ({
      campaignId: row.id,
      name: row.name,
      ...funnelRow(ofCampaign.get(row.id) ?? [], names, own),
      spend: { amountMinor: byCampaign.get(row.id)?.spend ?? 0, currency: row.currency },
    }))
    .filter((row) => row.leads + row.contacted + row.customers + row.spend.amountMinor > 0)
    // Spend in two currencies is not compared.
    .sort((a, b) => mostLeads(a, b) || a.name.localeCompare(b.name));
  const byCampaignShown = campaignRows.slice(0, MAIN_DASHBOARD_LIMITS.campaignsMax);

  const anythingNow = rows.length + rowsBefore.length + totals.size + modules.known.size > 0;
  return {
    period,
    previousPeriod,
    timezone,
    attribution,
    hasData:
      anythingNow ||
      syncedAt !== null ||
      (await db.businessMetricDaily.findFirst({ select: { id: true } })) !== null,
    headline: {
      leads,
      customers,
      money: ownFirst([own, ...totals.keys(), ...revenueCurrencies], own).map(moneyRows),
    },
    funnel: funnelOf({
      ads:
        syncedAt === null ? null : { now: everyCurrency('now'), before: everyCurrency('before') },
      modules,
      leads,
      contacted,
      customers,
    }),
    leadFunnel: {
      bySource,
      byCampaign: byCampaignShown,
      moreCampaigns: campaignRows.length - byCampaignShown.length,
    },
    leadsOverTime: leadsOverTime(
      period,
      leadDays,
      new Map(campaigns.map((row) => [row.id, row.name])),
    ),
    metaAds,
    modules: moduleBlocks(modules, own),
  };
}
