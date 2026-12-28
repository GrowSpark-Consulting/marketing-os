/**
 * The Meta Ads dashboard (Week 3 plan day 21; V1 plan 3.1 "Meta Ads dashboard", 3.9 "Every number has
 * Explain"; D31). Contract first, for Developer B's dashboard screen.
 *
 * Base: /api/v1/businesses/{businessId}
 * GET  …/meta/dashboard            ?from&to → metaDashboardSchema                                (any member)
 * POST …/meta/dashboard/explain    explainMetaMetricRequestSchema → metaMetricExplanationSchema  (Owner, Admin, Editor: drafts.write)
 *
 * The numbers
 * - They come from our own tables, which the syncs fill (D30): opening the dashboard never asks Facebook.
 *   `syncedAt` says how fresh they are.
 * - They count the campaigns made in Marketing OS. Only `adAccounts[].month` counts the whole ad account,
 *   campaigns made in Ads Manager included, because the monthly limit does.
 * - `from` and `to` are days in each ad account's own timezone, both included; send both or neither.
 *   Neither: the last 30 days, today included. At most 366 days. `previousPeriod` is as long, right before.
 * - **Nothing is ever converted.** `currencies` has one part per currency, the most used first; show them
 *   under each other. Usually there is one. None: no campaign has numbers or runs (`currencies` empty).
 * - `dailyReach` and `dailyFrequency` are averages of one day on which the ads were shown. Facebook counts people per day, and the same
 *   person can come back tomorrow, so days cannot be added up: do not call it "people reached this month".
 * - **`clicks` and `ctr` count link clicks since day 22**: clicks that lead somewhere (the form, the landing page).
 *   Before, they counted every click. `allClicks` has every click, also likes and "see more": show it smaller.
 * - `change` is the difference with the previous period in percent; null when that was zero or unknown.
 *
 * Explain
 * - Only when the person clicks: it uses AI credits (a medium task, no cost notice). The same question is
 *   answered from memory for 24 hours: `cached` true, `credits` 0.
 * - `nextSteps` are suggestions to read. They do nothing by themselves.
 * - AI cannot help: 503 with `details.reason` `ai_paused`, `ai_unavailable` or `ai_answer_unusable`; show the
 *   message, it is plain English. The dashboard itself never needs AI.
 *
 * Errors: 400 VALIDATION_ERROR, 401, 403 FORBIDDEN (Explain as Viewer), 404 (another business, rule 4),
 * 409 CONFLICT (Explain: META_DASHBOARD_CONFLICT_REASONS), 429, 503. Idempotency-Key (D15) on Explain.
 */
import { z } from 'zod';
import { campaignStatusSchema } from './campaigns.js';
import { LEAD_CONTACT_OUTCOMES } from './lead-forms.js';
import { moneySchema } from './money.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });
/** `2027-01-14`, a day in the ad account's timezone. */
const day = z.iso.date();
const metaId = z.string().regex(/^\d{1,32}$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const count = z.int().nonnegative();

export const META_DASHBOARD_LIMITS = Object.freeze({
  defaultDays: 30,
  maxDays: 366,
  /** Best and worst are only named among campaigns with at least this many leads in the period. */
  bestWorstMinLeads: 5,
  campaignsMax: 100,
  latestLeads: 10,
  nextStepsMax: 3,
});

const inOrder = (q: { from?: string | undefined; to?: string | undefined }) =>
  q.from === undefined || q.to === undefined || q.from <= q.to;
const notTooLong = (q: { from?: string | undefined; to?: string | undefined }) =>
  q.from === undefined ||
  q.to === undefined ||
  (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 < META_DASHBOARD_LIMITS.maxDays;
const inOrderIssue = { path: ['to'], message: '`to` must not be before `from`.' };
const tooLongIssue = { path: ['to'], message: 'Choose at most 366 days.' };

export const metaDashboardQuerySchema = z
  .strictObject({ from: day.optional(), to: day.optional() })
  .refine((q) => (q.from === undefined) === (q.to === undefined), {
    path: ['to'],
    error: 'Send both `from` and `to`, or neither.',
  })
  .refine(inOrder, inOrderIssue)
  .refine(notTooLong, tooLongIssue);
export type MetaDashboardQuery = z.infer<typeof metaDashboardQuerySchema>;

const period = z.strictObject({ from: day, to: day });

/** The numbers of a period, in one currency. */
export const metaMetricsSchema = z.strictObject({
  spent: moneySchema,
  impressions: count,
  /** People on an average day; someone who saw two campaigns counts twice. */
  dailyReach: count,
  /** How often one person saw the ads on an average day; null without reach. */
  dailyFrequency: z.number().nonnegative().nullable(),
  /** Link clicks (Meta's inline link clicks). */
  clicks: count,
  /** Every click on the ad, link clicks included. Optional since day 22: always sent. */
  allClicks: count.optional(),
  /** Link clicks per 100 impressions, in percent (1.25 is 1.25 %); null without impressions. */
  ctr: z.number().nonnegative().nullable(),
  /** The price of 1,000 impressions; null without impressions. */
  cpm: moneySchema.nullable(),
  leads: count,
  /** `spent` / `leads`; null without leads. */
  costPerLead: moneySchema.nullable(),
});
export type MetaMetrics = z.infer<typeof metaMetricsSchema>;

/** Also what Explain can be asked about. */
export const META_DASHBOARD_METRICS = [
  'spent',
  'impressions',
  'dailyReach',
  'dailyFrequency',
  'clicks',
  'ctr',
  'cpm',
  'leads',
  'costPerLead',
] as const satisfies readonly (keyof MetaMetrics)[];
export const metaDashboardMetricSchema = z.enum(META_DASHBOARD_METRICS);
export type MetaDashboardMetric = z.infer<typeof metaDashboardMetricSchema>;

const percentChange = z.number().nullable();
export const metaMetricsChangeSchema = z.strictObject({
  spent: percentChange,
  impressions: percentChange,
  dailyReach: percentChange,
  dailyFrequency: percentChange,
  clicks: percentChange,
  ctr: percentChange,
  cpm: percentChange,
  leads: percentChange,
  costPerLead: percentChange,
} satisfies Record<MetaDashboardMetric, typeof percentChange>);
export type MetaMetricsChange = z.infer<typeof metaMetricsChangeSchema>;

export const META_PACES = [
  /** More than 20 % below what the time that passed would suggest. */
  'slow',
  'on_track',
  /** More than 20 % above it. */
  'fast',
] as const;
export const metaPaceSchema = z.enum(META_PACES);
export type MetaPace = z.infer<typeof metaPaceSchema>;

/** Spend against the budget of a running campaign, since it started. */
export const campaignPacingSchema = z.strictObject({
  budget: moneySchema,
  budgetType: z.enum(['daily', 'lifetime']),
  spent: moneySchema,
  /** What an even spend would have come to by now, with today's budget. */
  expected: moneySchema,
  /** `spent` of `expected`, in percent, rounded down. */
  percent: count,
  pace: metaPaceSchema,
});

/** People see the same ad too often and click less. */
export const adFatigueSchema = z.strictObject({
  /** How often one person saw the ads in the last 7 full days. */
  frequency: z.number(),
  ctr: z.number(),
  previousCtr: z.number(),
  /** 25: the click rate fell by 25 %. */
  ctrDropPercent: z.number(),
  message: z.string(),
  nextStep: z.string(),
});

export const metaDashboardCampaignSchema = metaMetricsSchema.extend({
  campaignId: uuid,
  name: z.string(),
  status: campaignStatusSchema,
  adAccountExternalId: metaId,
  /** Null when it does not run now, or has just started. */
  pacing: campaignPacingSchema.nullable(),
  /** Frequency over the last 7 full days, whatever period is shown; null: not known (yet). */
  frequencyLast7Days: z.number().nonnegative().nullable(),
  /** Null: no warning. */
  fatigue: adFatigueSchema.nullable(),
});
export type MetaDashboardCampaign = z.infer<typeof metaDashboardCampaignSchema>;

const rankedCampaign = z.strictObject({
  campaignId: uuid,
  name: z.string(),
  leads: count,
  costPerLead: moneySchema,
});

export const metaDashboardCurrencySchema = z.strictObject({
  currency,
  totals: metaMetricsSchema,
  previous: metaMetricsSchema,
  change: metaMetricsChangeSchema,
  /** Every day of the period, also those without numbers (zeros). */
  byDay: z.array(
    z.strictObject({
      date: day,
      spent: moneySchema,
      impressions: count,
      /** Link clicks. */
      clicks: count,
      /** Every click. Optional since day 22: always sent. */
      allClicks: count.optional(),
      leads: count,
      costPerLead: moneySchema.nullable(),
    }),
  ),
  /** With numbers in the period, or running now; the most spent first, at most 100. */
  campaigns: z.array(metaDashboardCampaignSchema),
  /** How many more there are; they do count in the totals. */
  moreCampaigns: count,
  /**
   * By cost per lead, the lowest and the highest, among campaigns with at least 5 leads. With one such
   * campaign it is `best`, and `worst` is null.
   */
  best: rankedCampaign.nullable(),
  worst: rankedCampaign.nullable(),
  /** Plain words when `best` or `worst` is null: why. */
  bestWorstNote: z.string().nullable(),
});
export type MetaDashboardCurrency = z.infer<typeof metaDashboardCurrencySchema>;

/** The month that runs, for the whole ad account, whatever period is shown. */
export const adAccountMonthSchema = z.strictObject({
  /** `2027-01` */
  month: z.string().regex(/^\d{4}-\d{2}$/),
  spent: moneySchema,
  /** The monthly limit; null: none set. The four below are null with it. */
  limit: moneySchema.nullable(),
  /** Of the limit, rounded down; it can pass 100. */
  percentUsed: count.nullable(),
  /** The highest warning level passed: 80, 90 or 100 (settings, D30); null: below all. */
  warningLevel: z.number().nullable(),
  /** The limit is used up: the campaigns of this ad account are paused and on hold. */
  limitReached: z.boolean(),
  /** How much of the month has passed, in percent. */
  percentOfMonth: count,
  pace: metaPaceSchema.nullable(),
  /** The whole month, if it goes on like this. */
  projected: moneySchema,
});

export const metaDashboardAdAccountSchema = z.strictObject({
  externalId: metaId,
  name: z.string(),
  currency,
  timezone: z.string(),
  /** Null until this month's numbers were read. */
  month: adAccountMonthSchema.nullable(),
});

/** As the leads inbox shows them, without phone, email or answers: open the lead for those. */
export const metaDashboardLeadSchema = z.strictObject({
  id: uuid,
  submittedAt: isoDate,
  receivedAt: isoDate,
  contactOutcome: z.enum(LEAD_CONTACT_OUTCOMES),
  contact: z.strictObject({ id: uuid, name: z.string().nullable() }).nullable(),
  /** Null: not from a campaign of Marketing OS. */
  campaign: z.strictObject({ id: uuid, name: z.string() }).nullable(),
  formName: z.string().nullable(),
});

export const metaDashboardSchema = z.strictObject({
  period,
  previousPeriod: period,
  /** The last time Facebook's numbers were read; null: never. */
  syncedAt: isoDate.nullable(),
  currencies: z.array(metaDashboardCurrencySchema),
  adAccounts: z.array(metaDashboardAdAccountSchema),
  /** The newest 10, whatever period is shown. */
  latestLeads: z.array(metaDashboardLeadSchema),
});
export type MetaDashboard = z.infer<typeof metaDashboardSchema>;

// ---- Explain ---------------------------------------------------------------------------------------------

export const explainMetaMetricRequestSchema = z
  .strictObject({
    metric: metaDashboardMetricSchema,
    from: day,
    to: day,
    /** Needed only when the dashboard has more than one part in `currencies`. */
    currency: currency.optional(),
  })
  .refine(inOrder, inOrderIssue)
  .refine(notTooLong, tooLongIssue);
export type ExplainMetaMetricRequest = z.infer<typeof explainMetaMetricRequestSchema>;

/** `details.issues[].code` of a 400 on Explain (beyond Zod's own), on `currency`. */
export const EXPLAIN_REFUSED_CODES = [
  /** There are numbers in more than one currency: say which. */
  'currency_required',
] as const;

export const META_DASHBOARD_CONFLICT_REASONS = [
  /** No numbers in the period and the one before it: nothing to explain. */
  'no_numbers',
] as const;

export const metaMetricExplanationSchema = z.strictObject({
  metric: metaDashboardMetricSchema,
  period,
  previousPeriod: period,
  currency,
  /** Plain English, two to five sentences. */
  explanation: z.string(),
  /** Suggestions only, none to three. */
  nextSteps: z.array(z.string()).max(META_DASHBOARD_LIMITS.nextStepsMax),
  /** When the AI wrote it: the numbers are as of then. */
  explainedAt: isoDate,
  /** From the last 24 hours: nothing was charged. */
  cached: z.boolean(),
  /** AI credits this request used; 0 when `cached`. */
  credits: count,
});
export type MetaMetricExplanation = z.infer<typeof metaMetricExplanationSchema>;
