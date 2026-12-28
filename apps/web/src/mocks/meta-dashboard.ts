/**
 * MSW handlers for the Meta Ads dashboard and its Explain button (contracts shared/meta-dashboard.ts; D31),
 * the `meta-dashboard` group. The numbers are added up from the mock campaigns (`resultDays`), as
 * packages/gateway/src/meta/meta-dashboard.ts does from the synced tables. Days are UTC days here, close
 * enough for a mock.
 */
import {
  META_DASHBOARD_LIMITS,
  META_DASHBOARD_METRICS,
  explainMetaMetricRequestSchema,
  metaDashboardQuerySchema,
  metaDashboardSchema,
  metaMetricExplanationSchema,
  type ExplainMetaMetricRequest,
  type MetaDashboard,
  type MetaDashboardCurrency,
  type MetaDashboardQuery,
  type MetaMetricExplanation,
  type MetaMetrics,
  type MetaMetricsChange,
  type Money,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, idempotent, requireBusiness, requirePermission } from './accounts';
import { getMockAi } from './ai';
import { getMockCampaigns, type MockCampaign } from './campaign-publishing';
import { spentThisMonth, type MockResultDay } from './campaign-results';
import { getMockDb, saveMockDb, type MockDb } from './db';
import { getMockLeads } from './lead-forms';
import { MockApiError, conflict, handle, ok, parseInput, readBody } from './respond';
import { getMockSpendLimit } from './spend-limits';

const DASHBOARD = `${API_BASE_URL}/api/v1/businesses/:businessId/meta/dashboard`;
const DAY_MS = 24 * 60 * 60 * 1000;
type Period = MetaDashboard['period'];

const textOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const daysAfter = (day: string, days: number) => textOf(Date.parse(day) + days * DAY_MS);
const lengthOf = ({ from, to }: Period) => (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
const before = (period: Period): Period => ({
  from: daysAfter(period.from, -lengthOf(period)),
  to: daysAfter(period.from, -1),
});

function periodOf({ from, to }: MetaDashboardQuery): Period {
  if (from !== undefined && to !== undefined) return { from, to };
  const today = textOf(Date.now());
  return { from: daysAfter(today, 1 - META_DASHBOARD_LIMITS.defaultDays), to: today };
}

const daysIn = (rows: readonly MockCampaign[], { from, to }: Period): MockResultDay[] =>
  rows.flatMap(({ resultDays = [] }) => resultDays.filter(({ day }) => day >= from && day <= to));

const ratio = (a: number, b: number) => (b === 0 ? null : Number((a / b).toFixed(2)));

function metricsOf(days: readonly MockResultDay[], currency: string): MetaMetrics {
  const sum = (part: Exclude<keyof MockResultDay, 'day'>) =>
    days.reduce((total, day) => total + (day[part] ?? 0), 0);
  const money = (amountMinor: number): Money => ({
    amountMinor: Math.round(amountMinor),
    currency,
  });
  const [spent, leads, clicks] = [sum('spentMinor'), sum('leads'), sum('clicks')];
  const [impressions, reach] = [sum('impressions'), sum('reach')];
  const shown = new Set(days.filter((day) => (day.impressions ?? 0) > 0).map(({ day }) => day))
    .size;
  return {
    spent: money(spent),
    impressions,
    dailyReach: shown === 0 ? 0 : Math.round(reach / shown),
    dailyFrequency: ratio(impressions, reach),
    clicks,
    ctr: ratio(clicks * 100, impressions),
    cpm: impressions === 0 ? null : money((spent * 1000) / impressions),
    leads,
    costPerLead: leads === 0 ? null : money(spent / leads),
  };
}

const plain = (value: Money | number | null) =>
  value === null || typeof value === 'number' ? value : value.amountMinor;

const changeOf = (now: MetaMetrics, then: MetaMetrics) =>
  Object.fromEntries(
    META_DASHBOARD_METRICS.map((metric) => {
      const [a, b] = [plain(now[metric]), plain(then[metric])];
      const change = a === null || b === null || b === 0 ? null : ((a - b) * 100) / b;
      return [metric, change === null ? null : Number(change.toFixed(1))];
    }),
  ) as MetaMetricsChange;

function bestAndWorst(
  campaigns: MetaDashboardCurrency['campaigns'],
): Pick<MetaDashboardCurrency, 'best' | 'worst' | 'bestWorstNote'> {
  const least = String(META_DASHBOARD_LIMITS.bestWorstMinLeads);
  const ranked = campaigns
    .flatMap(({ campaignId, name, leads, costPerLead }) =>
      costPerLead === null || leads < META_DASHBOARD_LIMITS.bestWorstMinLeads
        ? []
        : [{ campaignId, name, leads, costPerLead }],
    )
    .sort((a, b) => a.costPerLead.amountMinor - b.costPerLead.amountMinor || b.leads - a.leads);
  const best = ranked[0] ?? null;
  const worst = ranked.length > 1 ? (ranked.at(-1) ?? null) : null;
  return {
    best,
    worst,
    bestWorstNote:
      best === null
        ? `No campaign has ${least} leads in this period yet, so it is too early to name the best and the worst.`
        : worst === null
          ? `Only one campaign has at least ${least} leads in this period, so there is nothing to compare it with yet.`
          : null,
  };
}

function currencyPart(
  currency: string,
  rows: readonly MockCampaign[],
  period: Period,
): MetaDashboardCurrency {
  const totals = metricsOf(daysIn(rows, period), currency);
  const previous = metricsOf(daysIn(rows, before(period)), currency);
  const campaigns = rows
    .filter((row) => row.status === 'active' || daysIn([row], period).length > 0)
    .map((row) => ({
      ...metricsOf(daysIn([row], period), currency),
      campaignId: row.id,
      name: row.name,
      status: row.status,
      adAccountExternalId: row.adAccount.externalId,
      pacing: row.onDashboard?.pacing ?? null,
      frequencyLast7Days: row.onDashboard?.frequencyLast7Days ?? null,
      fatigue: row.onDashboard?.fatigue ?? null,
    }))
    .sort((a, b) => b.spent.amountMinor - a.spent.amountMinor);
  const max = META_DASHBOARD_LIMITS.campaignsMax;
  return {
    currency,
    totals,
    previous,
    change: changeOf(totals, previous),
    byDay: Array.from({ length: lengthOf(period) }, (_, index) => {
      const date = daysAfter(period.from, index);
      const { spent, impressions, clicks, leads, costPerLead } = metricsOf(
        daysIn(rows, { from: date, to: date }),
        currency,
      );
      return { date, spent, impressions, clicks, leads, costPerLead };
    }),
    campaigns: campaigns.slice(0, max),
    moreCampaigns: Math.max(0, campaigns.length - max),
    ...bestAndWorst(campaigns),
  };
}

function monthOf(
  db: MockDb,
  businessId: string,
  { externalId, currency }: MockCampaign['adAccount'],
): MetaDashboard['adAccounts'][number]['month'] {
  const limit = getMockSpendLimit(db, businessId, externalId);
  const month = spentThisMonth(db, businessId, { externalId, currency }, limit);
  if (month === null) return null;
  const now = new Date();
  const days = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const { percent } = month;
  const expected = limit === null ? null : (limit.amountMinor * now.getUTCDate()) / days;
  const spent = month.spent.amountMinor;
  return {
    month: month.month,
    spent: month.spent,
    limit,
    percentUsed: percent,
    warningLevel: [100, 90, 80].find((level) => (percent ?? 0) >= level) ?? null,
    limitReached: (percent ?? 0) >= 100,
    percentOfMonth: Math.floor((now.getUTCDate() * 100) / days),
    pace:
      expected === null
        ? null
        : spent < expected * 0.8
          ? 'slow'
          : spent > expected * 1.2
            ? 'fast'
            : 'on_track',
    projected: { amountMinor: Math.round((spent * days) / now.getUTCDate()), currency },
  };
}

function dashboardOf(db: MockDb, businessId: string, query: MetaDashboardQuery): MetaDashboard {
  const period = periodOf(query);
  const rows = getMockCampaigns(db).filter((row) => row.businessId === businessId);
  const withNumbers = { from: before(period).from, to: period.to };
  const counted = rows.filter(
    (row) => row.status === 'active' || daysIn([row], withNumbers).length > 0,
  );
  const accounts = new Map(rows.map(({ adAccount }) => [adAccount.externalId, adAccount]));
  const byCurrency = new Map<string, MockCampaign[]>();
  for (const row of counted) {
    const { currency } = row.adAccount;
    byCurrency.set(currency, [...(byCurrency.get(currency) ?? []), row]);
  }
  return {
    period,
    previousPeriod: before(period),
    syncedAt:
      rows
        .flatMap(({ syncedAt }) => syncedAt ?? [])
        .sort()
        .at(-1) ?? null,
    currencies: [...byCurrency]
      .sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))
      .map(([currency, campaigns]) => currencyPart(currency, campaigns, period)),
    adAccounts: [...accounts.values()].map((account) => ({
      externalId: account.externalId,
      name: account.name,
      currency: account.currency,
      timezone: account.timezone,
      month: monthOf(db, businessId, account),
    })),
    latestLeads: getMockLeads(db, businessId)
      .slice(0, META_DASHBOARD_LIMITS.latestLeads)
      .map(({ id, submittedAt, receivedAt, contactOutcome, contact, form }) => ({
        ...{ id, submittedAt, receivedAt, contactOutcome },
        contact: contact === null ? null : { id: contact.id, name: contact.name },
        campaign: null,
        formName: form.name,
      })),
  };
}

// ---- Explain ---------------------------------------------------------------------------------------------

type MockDbWithExplanations = MockDb & { explanations?: Record<string, MetaMetricExplanation> };

function explain(
  db: MockDb,
  businessId: string,
  { metric, from, to, currency }: ExplainMetaMetricRequest,
): MetaMetricExplanation {
  const { period, previousPeriod, currencies } = dashboardOf(db, businessId, { from, to });
  if (currency === undefined && currencies.length > 1) {
    const message = 'There are numbers in more than one currency. Choose which to explain.';
    throw new MockApiError(400, 'VALIDATION_ERROR', message, {
      issues: [{ path: 'currency', code: 'currency_required', message }],
    });
  }
  const part = currencies.find((item) => item.currency === (currency ?? currencies[0]?.currency));
  if (part === undefined || (part.totals.impressions === 0 && part.previous.impressions === 0)) {
    throw conflict('no_numbers', 'There are no numbers in this period yet, so nothing to explain.');
  }
  const known = ((db as MockDbWithExplanations).explanations ??= {});
  const key = [businessId, metric, from, to, part.currency].join(':');
  const kept = known[key];
  if (kept !== undefined) return { ...kept, cached: true, credits: 0 };
  const ai = getMockAi(db);
  if (ai.paused || process.env.NEXT_PUBLIC_MOCK_AI_PAUSED === '1') {
    throw new MockApiError(
      503,
      'SERVICE_UNAVAILABLE',
      'AI is paused, our team has been notified. Try again later, or compare the numbers of your campaigns yourself.',
      { reason: 'ai_paused' },
    );
  }
  const change = part.change[metric];
  const answer: MetaMetricExplanation = {
    metric,
    period,
    previousPeriod,
    currency: part.currency,
    explanation:
      change === null
        ? 'There is nothing to compare this number with yet. (Mock answer.)'
        : `This number is ${String(Math.abs(change))} % ${change < 0 ? 'lower' : 'higher'} than in the days before. (Mock answer.)`,
    nextSteps: ['Compare your campaigns in the list.', 'Look again when a week has passed.'],
    explainedAt: new Date().toISOString(),
    cached: false,
    credits: 4,
  };
  known[key] = answer;
  ai.usage.push({ businessId, task: 'content.everyday', credits: 4, at: answer.explainedAt });
  saveMockDb();
  return answer;
}

type BusinessParams = { businessId: string };

export const metaDashboardHandlers = [
  http.get<BusinessParams>(DASHBOARD, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const { business } = requireBusiness(db, authenticate(request, db), params.businessId);
      const query = parseInput(
        metaDashboardQuerySchema,
        Object.fromEntries(new URL(request.url).searchParams),
      );
      return ok(metaDashboardSchema, dashboardOf(db, business.id, query));
    }),
  ),

  http.post<BusinessParams>(`${DASHBOARD}/explain`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      requirePermission(role, 'drafts.write');
      const input = parseInput(explainMetaMetricRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () =>
        ok(metaMetricExplanationSchema, explain(db, business.id, input)),
      );
    }),
  ),
];
