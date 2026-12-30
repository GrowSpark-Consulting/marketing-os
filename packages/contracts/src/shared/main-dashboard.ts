/**
 * The main dashboard (V1 plan 3.5, 3.6, 3.9; Week 8; D45, D46). What each number means: metrics.ts and docs/metrics.md.
 *
 * Base: /api/v1/businesses/{businessId}
 * GET  …/dashboard            ?from&to&attribution → mainDashboardSchema                        (any member)
 * GET  …/dashboard/actions    → dashboardActionsSchema                                          (any member)
 * POST …/dashboard/explain    explainDashboardRequestSchema → dashboardExplanationSchema        (Owner, Admin, Editor: drafts.write)
 *
 * - `from` and `to` are calendar days, both included; send both or neither. Neither: the last 30 days, today included. At most
 *   366. `previousPeriod` is as long, right before; every `previous` and `change` compares with it.
 * - Leads, customers and revenue count days of the business's timezone; ad numbers days of the ad account.
 * - **Nothing is converted.** `money` has one entry per currency; show them under each other, never as one sum.
 * - `attribution`: which touch gets the credit for a customer in `leadFunnel` and `costPerCustomer`: `last` (default) or
 *   `first`. The totals are the same either way.
 * - Opening it never calls Facebook or the AI. Explain does call the AI, on a click only, as on the Meta dashboard (D31).
 *
 * Errors: 400 VALIDATION_ERROR, 401, 403 (Explain as Viewer), 404 (another business), 409 CONFLICT (Explain: `no_numbers`), 429,
 * 503 (Explain: `ai_paused`, `ai_unavailable`, `ai_answer_unusable`).
 */
import { z } from 'zod';
import { activityEntrySchema } from './activity.js';
import { aiAllowanceLevelSchema } from './ai.js';
import { touchSourceSchema } from './contact-touches.js';
import { attributionSchema, metricModuleSchema } from './metrics.js';
import { moneySchema } from './money.js';
import { notificationSchema } from './notifications.js';
import { permissionSchema } from './permissions.js';

const uuid = z.uuid();
const day = z.iso.date();
const isoDate = z.iso.datetime({ offset: false });
const count = z.int().nonnegative();
const currency = z.string().regex(/^[A-Z]{3}$/);
const percent = z.number().nonnegative().nullable();
const change = z.number().nullable();

export const MAIN_DASHBOARD_LIMITS = Object.freeze({
  defaultDays: 30,
  maxDays: 366,
  campaignsMax: 20,
  chartCampaignsMax: 5,
  approvalsMax: 5,
  alertsMax: 5,
  activityMax: 8,
  nextStepsMax: 5,
});

const periodRules = <
  T extends z.ZodObject<{ from: z.ZodType<string | undefined>; to: z.ZodType<string | undefined> }>,
>(
  schema: T,
): T =>
  schema
    .refine((q) => (q.from === undefined) === (q.to === undefined), {
      path: ['to'],
      error: 'Send both `from` and `to`, or neither.',
    })
    .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, {
      path: ['to'],
      error: '`to` must not be before `from`.',
    })
    .refine(
      (q) =>
        q.from === undefined ||
        q.to === undefined ||
        (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 < MAIN_DASHBOARD_LIMITS.maxDays,
      { path: ['to'], error: 'Choose at most 366 days.' },
    );

export const mainDashboardQuerySchema = periodRules(
  z.strictObject({
    from: day.optional(),
    to: day.optional(),
    attribution: attributionSchema.default('last'),
  }),
);
export type MainDashboardQuery = z.output<typeof mainDashboardQuerySchema>;

const period = z.strictObject({ from: day, to: day });

export const comparedCountSchema = z.strictObject({ value: count, previous: count, change });
export type ComparedCount = z.infer<typeof comparedCountSchema>;
/** `value` null: cannot be worked out, e.g. a cost per lead without leads. */
export const comparedMoneySchema = z.strictObject({
  value: moneySchema.nullable(),
  previous: moneySchema.nullable(),
  change,
});
export type ComparedMoney = z.infer<typeof comparedMoneySchema>;

export const dashboardMoneySchema = z.strictObject({
  currency,
  spend: comparedMoneySchema,
  costPerLead: comparedMoneySchema,
  revenue: comparedMoneySchema,
  costPerCustomer: comparedMoneySchema,
});
export type DashboardMoney = z.infer<typeof dashboardMoneySchema>;

export const FUNNEL_STEPS = ['reached', 'engaged', 'leads', 'replies', 'customers'] as const;
export const funnelStepSchema = z.strictObject({
  step: z.enum(FUNNEL_STEPS),
  /** Plain English, e.g. "Contacted" for `replies` until a messaging module reports replies. */
  label: z.string(),
  /** Null: nothing measures this step yet; show the label with "Not measured yet". */
  value: count.nullable(),
  previous: count.nullable(),
  change,
  /** Of the step before, in percent. It can pass 100: customers may come from leads of earlier weeks. */
  ofPrevious: percent,
  note: z.string(),
});
export type FunnelStep = z.infer<typeof funnelStepSchema>;

/** Source or campaign → lead → contacted → customer, with the value. */
export const leadFunnelRowSchema = z.strictObject({
  leads: count,
  contacted: count,
  customers: count,
  /** Per currency; empty: no value was given. */
  revenue: z.array(moneySchema),
  /** Contacted of the leads, customers of the leads, in percent; null without leads. */
  contactedRate: percent,
  customerRate: percent,
});
export type LeadFunnelRow = z.infer<typeof leadFunnelRowSchema>;

export const leadSourceRowSchema = leadFunnelRowSchema.extend({
  /** Null: a customer from before sources were kept. `import`: only customers, never leads. */
  source: touchSourceSchema.nullable(),
  label: z.string(),
});
export const leadCampaignRowSchema = leadFunnelRowSchema.extend({
  campaignId: uuid,
  name: z.string(),
  spend: moneySchema,
});

export const leadsSeriesSchema = z.strictObject({
  /** A touch source or `campaign:<id>`. */
  key: z.string(),
  kind: z.enum(['source', 'campaign']),
  label: z.string(),
  /** One number for each entry of `buckets`. */
  values: z.array(count),
});
export type LeadsSeries = z.infer<typeof leadsSeriesSchema>;

/** Where a block or a step leads: a path inside the web app, `/b/{businessId}/…`; null: that screen does not exist yet. */
const link = z.string().nullable();

export const META_BLOCK_STATUSES = ['not_connected', 'no_campaigns', 'ready'] as const;
const rankedCampaign = z.strictObject({
  campaignId: uuid,
  name: z.string(),
  leads: count,
  costPerLead: moneySchema,
});
export const dashboardMetaBlockSchema = z.strictObject({
  status: z.enum(META_BLOCK_STATUSES),
  link,
  /** When Facebook's numbers were last read; null: never. */
  syncedAt: isoDate.nullable(),
  currencies: z.array(
    z.strictObject({
      currency,
      spend: comparedMoneySchema,
      /** As Facebook counts them. */
      leads: comparedCountSchema,
      costPerLead: comparedMoneySchema,
      best: rankedCampaign.nullable(),
      worst: rankedCampaign.nullable(),
    }),
  ),
  /** This calendar month against the limit, for each ad account, whatever period is shown. */
  budgets: z.array(
    z.strictObject({
      adAccountName: z.string(),
      spent: moneySchema,
      limit: moneySchema.nullable(),
      percentUsed: count.nullable(),
    }),
  ),
});
export type DashboardMetaBlock = z.infer<typeof dashboardMetaBlockSchema>;

export const dashboardModuleBlockSchema = z.strictObject({
  module: metricModuleSchema,
  /** `not_set_up`: it never sent a number. */
  status: z.enum(['not_set_up', 'ready']),
  /** What to do next, while it is not set up. */
  nextStep: z.string().nullable(),
  link,
  /** The numbers it sent, in the order to show; each has either `count` or `money`. */
  metrics: z.array(
    z.strictObject({
      key: z.string(),
      label: z.string(),
      count: comparedCountSchema.nullable(),
      money: comparedMoneySchema.nullable(),
    }),
  ),
});
export type DashboardModuleBlock = z.infer<typeof dashboardModuleBlockSchema>;

export const mainDashboardSchema = z.strictObject({
  period,
  previousPeriod: period,
  /** The business's; its days are the days of leads, customers and revenue. */
  timezone: z.string(),
  attribution: attributionSchema,
  /** False: no lead, customer or spend ever. Show how to start instead of zeros. */
  hasData: z.boolean(),
  headline: z.strictObject({
    leads: comparedCountSchema,
    customers: comparedCountSchema,
    /** The business's own currency first; it is always there. */
    money: z.array(dashboardMoneySchema).min(1),
  }),
  funnel: z.array(funnelStepSchema),
  leadFunnel: z.strictObject({
    /** The most leads first. */
    bySource: z.array(leadSourceRowSchema),
    /** Campaigns of Marketing OS with leads, customers or spend in the period; the most leads first, at most 20. */
    byCampaign: z.array(leadCampaignRowSchema),
    moreCampaigns: count,
  }),
  leadsOverTime: z.strictObject({
    /** One day each up to 31 days, then weeks, then months. The first and the last may be shorter. */
    unit: z.enum(['day', 'week', 'month']),
    buckets: z.array(period),
    /** Sources first, then the campaigns with the most leads (at most 5). A campaign's leads are in its source too. */
    series: z.array(leadsSeriesSchema),
  }),
  metaAds: dashboardMetaBlockSchema,
  modules: z.array(dashboardModuleBlockSchema),
});
export type MainDashboard = z.infer<typeof mainDashboardSchema>;

// ---- What to do today --------------------------------------------------------------------------------------

export const SMART_STEP_KINDS = [
  'leads_waiting',
  'reconnect_facebook',
  'ads_need_attention',
  'cost_per_lead_up',
  'ai_allowance_low',
  'no_monthly_limit',
  'no_meta_spending_limit',
  'customers_without_value',
] as const;
/** Found by fixed rules in the business's own numbers. No AI, no credits. */
export const smartStepSchema = z.strictObject({
  kind: z.enum(SMART_STEP_KINDS),
  title: z.string(),
  detail: z.string(),
  link: z.string(),
  linkLabel: z.string(),
  /** Who can do it; others see the step without its link. */
  permission: permissionSchema,
});
export type SmartStep = z.infer<typeof smartStepSchema>;

export const dashboardActionsSchema = z.strictObject({
  /** Most urgent first, at most 5. */
  nextSteps: z.array(smartStepSchema),
  approvals: z.strictObject({
    pending: count,
    /** The newest, at most 5. */
    items: z.array(
      z.strictObject({ id: uuid, title: z.string(), expiresAt: isoDate, link: z.string() }),
    ),
  }),
  /** The signed-in member's unread notifications, newest first, at most 5; approvals are left out, they are above. */
  alerts: z.array(notificationSchema),
  activity: z.array(activityEntrySchema),
  ai: z.strictObject({
    creditsUsed: count,
    allowanceCredits: count,
    percentUsed: z.number().nonnegative(),
    level: aiAllowanceLevelSchema,
    /** By our team for everyone, or by an Owner of this business. */
    paused: z.boolean(),
  }),
});
export type DashboardActions = z.infer<typeof dashboardActionsSchema>;

// ---- Explain ----------------------------------------------------------------------------------------------

/** The headline numbers and the steps of the funnel. */
export const DASHBOARD_EXPLAIN_METRICS = [
  'spend',
  'leads',
  'costPerLead',
  'customers',
  'revenue',
  'costPerCustomer',
  'reached',
  'engaged',
  'replies',
] as const;
export const dashboardExplainMetricSchema = z.enum(DASHBOARD_EXPLAIN_METRICS);
export type DashboardExplainMetric = z.infer<typeof dashboardExplainMetricSchema>;

export const explainDashboardRequestSchema = periodRules(
  z.strictObject({
    metric: dashboardExplainMetricSchema,
    from: day,
    to: day,
    /** For money. Left out: the business's own. */
    currency: currency.optional(),
    attribution: attributionSchema.default('last'),
  }),
);
export type ExplainDashboardRequest = z.output<typeof explainDashboardRequestSchema>;

export const dashboardExplanationSchema = z.strictObject({
  metric: dashboardExplainMetricSchema,
  period,
  previousPeriod: period,
  currency,
  attribution: attributionSchema,
  explanation: z.string(),
  /** Suggestions to read, none to three. They do nothing by themselves. */
  nextSteps: z.array(z.string()).max(3),
  explainedAt: isoDate,
  /** From the last 24 hours: nothing was charged. */
  cached: z.boolean(),
  credits: count,
});
export type DashboardExplanation = z.infer<typeof dashboardExplanationSchema>;
