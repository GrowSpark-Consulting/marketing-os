/**
 * What every number of a dashboard means (V1 plan 3.1, 3.5, 3.6; Week 8; D45). The words are in docs/metrics.md; a test
 * compares the two. Every dashboard uses these definitions, so the same name is the same number everywhere.
 *
 * - **Currencies are never added together or converted.** Money comes per currency.
 * - **Days:** `business` numbers count days in the business's timezone; `ad_account` numbers (Meta's) in the ad account's, as
 *   Meta Ads Manager does.
 * - **Attribution:** a customer and its value count for one touch: the last one before the sale (default) or the first one.
 *   They are two views of the same money and are never added together.
 */
import { z } from 'zod';

export interface MetricDefinition {
  label: string;
  unit: 'money' | 'count' | 'percent';
  days: 'business' | 'ad_account';
  /** Whether the days can be added up to a longer period. */
  addsUp: boolean;
  /** Which way is good news; null: neither. */
  better: 'up' | 'down' | null;
  /** In plain words, for a help text. */
  meaning: string;
}

const metric = (definition: MetricDefinition): MetricDefinition => Object.freeze(definition);

export const METRICS = Object.freeze({
  spend: metric({
    label: 'Total spend',
    unit: 'money',
    days: 'ad_account',
    addsUp: true,
    better: null,
    meaning: 'What the campaigns made in Marketing OS spent.',
  }),
  impressions: metric({
    label: 'Impressions',
    unit: 'count',
    days: 'ad_account',
    addsUp: true,
    better: 'up',
    meaning: 'How often the ads were shown.',
  }),
  reach: metric({
    label: 'People reached',
    unit: 'count',
    days: 'ad_account',
    addsUp: false,
    better: 'up',
    meaning:
      'People who saw something of you, counted once a day: the same person on two days counts twice.',
  }),
  link_clicks: metric({
    label: 'Link clicks',
    unit: 'count',
    days: 'ad_account',
    addsUp: true,
    better: 'up',
    meaning: 'Clicks on an ad that lead to the form or the website.',
  }),
  ctr: metric({
    label: 'Click rate (CTR)',
    unit: 'percent',
    days: 'ad_account',
    addsUp: false,
    better: 'up',
    meaning: 'Link clicks per 100 impressions.',
  }),
  cpm: metric({
    label: 'Price of 1,000 impressions (CPM)',
    unit: 'money',
    days: 'ad_account',
    addsUp: false,
    better: 'down',
    meaning: 'Spend per 1,000 impressions.',
  }),
  leads: metric({
    label: 'Leads',
    unit: 'count',
    days: 'business',
    addsUp: true,
    better: 'up',
    meaning:
      'Enquiries from every channel. Someone who enquires twice is two leads; imported contacts are not leads.',
  }),
  cost_per_lead: metric({
    label: 'Cost per lead',
    unit: 'money',
    days: 'ad_account',
    addsUp: false,
    better: 'down',
    meaning: 'Ad spend divided by the leads the ads brought, as Facebook counts them.',
  }),
  replies: metric({
    label: 'Replies',
    unit: 'count',
    days: 'business',
    addsUp: true,
    better: 'up',
    meaning:
      'Leads that replied to a message. Until WhatsApp or email is set up: leads your team marked as contacted.',
  }),
  contacted: metric({
    label: 'Contacted',
    unit: 'count',
    days: 'business',
    addsUp: true,
    better: 'up',
    meaning: 'Leads whose status changed from New to Contacted or Customer.',
  }),
  customers_won: metric({
    label: 'Customers won',
    unit: 'count',
    days: 'business',
    addsUp: true,
    better: 'up',
    meaning: 'Contacts marked as Customer, on the day they became one.',
  }),
  revenue: metric({
    label: 'Revenue',
    unit: 'money',
    days: 'business',
    addsUp: true,
    better: 'up',
    meaning: 'The value you gave the customers you won, on the day they became customers.',
  }),
  cost_per_customer: metric({
    label: 'Cost per customer',
    unit: 'money',
    days: 'business',
    addsUp: false,
    better: 'down',
    meaning: 'Ad spend divided by the customers those ads brought.',
  }),
});
export type MetricName = keyof typeof METRICS;

export const ATTRIBUTIONS = ['last', 'first'] as const;
/** Which touch of a customer gets the credit. */
export const attributionSchema = z.enum(ATTRIBUTIONS);
export type Attribution = z.infer<typeof attributionSchema>;

const rounded = (value: number, digits: number) => Number(value.toFixed(digits));

/** `part` of `whole` in percent; null without a whole. */
export const percentOf = (part: number, whole: number, digits = 1): number | null =>
  whole === 0 ? null : rounded((part * 100) / whole, digits);

/** Minor units for each one; null for none. */
export const costPer = (spendMinor: number, count: number): number | null =>
  count === 0 ? null : Math.round(spendMinor / count);

/** In percent of what it was, one decimal; null when that was nothing or either is not known. */
export const changePercent = (now: number | null, before: number | null): number | null =>
  now === null || before === null || before === 0
    ? null
    : rounded(((now - before) * 100) / before, 1);

// ---- What the other modules send -------------------------------------------------------------------------

/** The modules that report daily numbers. Meta ads and contacts are read from their own tables. */
export const METRIC_MODULES = ['website', 'messaging', 'social'] as const;
export const metricModuleSchema = z.enum(METRIC_MODULES);
export type MetricModule = z.infer<typeof metricModuleSchema>;

interface ModuleMetric {
  label: string;
  unit: 'count' | 'money';
  /** The step of the main funnel it is added to. */
  funnel?: 'reached' | 'engaged' | 'replies';
  /** Shown as of the last day of the period instead of added up, e.g. followers. */
  latest?: true;
}

/**
 * The numbers a module may report, one value per day. A new one is added here first (Developer A reviews); an unknown key
 * is refused. Rates are not here: the dashboard works them out from the counts.
 */
export const MODULE_METRICS = {
  website: {
    visitors: { label: 'Visitors', unit: 'count', funnel: 'engaged' },
    page_views: { label: 'Page views', unit: 'count' },
    form_submissions: { label: 'Forms sent', unit: 'count' },
    search_impressions: { label: 'Shown in Google Search', unit: 'count' },
    search_clicks: { label: 'Clicks from Google Search', unit: 'count' },
    posts_published: { label: 'Blog posts published', unit: 'count' },
  },
  messaging: {
    sent: { label: 'Messages sent', unit: 'count' },
    delivered: { label: 'Delivered', unit: 'count' },
    read: { label: 'Read or opened', unit: 'count' },
    replies: { label: 'Leads that replied', unit: 'count', funnel: 'replies' },
    clicks: { label: 'Clicked', unit: 'count' },
    unsubscribes: { label: 'Unsubscribed', unit: 'count' },
    spend: { label: 'Messaging spend', unit: 'money' },
  },
  social: {
    reach: { label: 'People reached', unit: 'count', funnel: 'reached' },
    engagements: { label: 'Likes, comments and shares', unit: 'count', funnel: 'engaged' },
    posts_published: { label: 'Posts published', unit: 'count' },
    followers: { label: 'Followers', unit: 'count', latest: true },
  },
} as const satisfies Record<MetricModule, Record<string, ModuleMetric>>;

export const moduleMetricOf = (module: MetricModule, key: string): ModuleMetric | undefined =>
  Object.hasOwn(MODULE_METRICS[module], key)
    ? (MODULE_METRICS[module] as Record<string, ModuleMetric>)[key]
    : undefined;

const day = z.iso.date();

/**
 * One day of one module, as it stands at `asOf`: the event `module.metrics_reported` (docs/events/README.md).
 *
 * - `value` is the whole day so far, never "one more". Sending a day again replaces it; an older `asOf` changes nothing.
 * - `date` is a day in the business's timezone.
 * - Money needs `currency` (minor units); a count must not have one. Two currencies are two entries.
 */
export const moduleMetricsSchema = z
  .strictObject({
    module: metricModuleSchema,
    date: day,
    asOf: z.iso.datetime({ offset: false }),
    metrics: z
      .array(
        z.strictObject({
          key: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/),
          value: z.int().nonnegative(),
          currency: z
            .string()
            .regex(/^[A-Z]{3}$/)
            .optional(),
        }),
      )
      .min(1)
      .max(50),
  })
  .superRefine(({ module, metrics }, ctx) => {
    const seen = new Set<string>();
    for (const [i, { key, currency }] of metrics.entries()) {
      const problem = (field: string, message: string) => {
        ctx.addIssue({ code: 'custom', path: ['metrics', i, field], message });
      };
      const known = moduleMetricOf(module, key);
      if (known === undefined) {
        problem('key', `${module} has no metric "${key}"`);
        continue;
      }
      if ((known.unit === 'money') !== (currency !== undefined)) {
        problem('currency', known.unit === 'money' ? 'Money needs a currency' : 'Only for money');
      }
      const name = `${key} ${currency ?? ''}`;
      if (seen.has(name)) problem('key', 'Sent twice');
      seen.add(name);
    }
  });
export type ModuleMetrics = z.infer<typeof moduleMetricsSchema>;
