/**
 * Meta's numbers and what became of our campaigns (Week 3 plan day 20; D30). Marketing API v27.0, read in
 * Meta's docs on 28 Dec 2026 ("Insights", "Insights best practices", the ad account, campaign, ad set and
 * ad references, "Rate limiting").
 *
 * Few calls: one request for a whole ad account per level, for all its campaigns at once. Meta counts every
 * ID of a multi-ID read, and every request inside a batch, as a call of its own, so neither would save any.
 * Every call waits in the ad account's own line of the limiter.
 *
 * - Dates are days in the ad account's timezone, `until` included.
 * - Meta leaves out days (and objects) without delivery.
 * - `spend` and `cpm` are decimal text in whole currency units ("5339.5"); budgets are whole numbers in the
 *   currency's smallest unit.
 * - `lead` in `actions` is "All offsite leads plus all On-Facebook leads": forms and Pixel together.
 */
import { z } from 'zod';
import type { MetaClient } from './client.js';
import { MetaApiError } from './errors.js';

const idString = z
  .union([z.string(), z.number().int()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,32}$/));
const decimalText = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().regex(/^\d+(?:\.\d+)?$/));
const count = z
  .union([z.string().regex(/^\d+$/), z.number().int().nonnegative()])
  .transform(Number);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function unclear(): MetaApiError {
  return new MetaApiError({
    kind: 'unavailable',
    httpStatus: 200,
    code: null,
    subcode: null,
    fbtraceId: null,
    tokenProblem: null,
    retryAfterSeconds: null,
  });
}

/** `"5339.5"` in rupees → 533950 paise, without floats; more digits than the currency has are rounded. */
export function minorFromDecimal(text: string, currency: string): number {
  const digits =
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  const [whole = '0', fraction = ''] = text.split('.');
  const kept = fraction.slice(0, digits).padEnd(digits, '0');
  const roundUp = Number(fraction[digits] ?? '0') >= 5 ? 1n : 0n;
  const minor = Number(BigInt(`${whole}${kept}`) + roundUp);
  if (!Number.isSafeInteger(minor)) throw unclear();
  return minor;
}

export type InsightsLevel = 'account' | 'campaign' | 'adset' | 'ad';

export interface InsightsRow {
  /** Meta's ID of the object the row is about (the ad account for `account`). */
  objectId: string;
  /** Null for `account`. */
  campaignId: string | null;
  /** `2026-12-28`, a day of the ad account. */
  date: string;
  spendMinor: number;
  impressions: number;
  reach: number;
  /** Every click, also likes and "see more". */
  clicks: number;
  /** `inline_link_clicks`: clicks that lead to the form, the landing page or another place on or off Facebook. */
  linkClicks: number;
  leads: number;
  /** Percent, as Meta gives it. */
  ctr: string;
  cpmMinor: number;
  frequency: string;
}

const actionsSchema = z
  .array(z.object({ action_type: z.string(), value: decimalText }))
  .default([]);

/** Forms and Pixel together; Meta's own total when it gives one. */
export function leadsOf(actions: z.infer<typeof actionsSchema>): number {
  const value = (type: string) =>
    Math.round(Number(actions.find((a) => a.action_type === type)?.value ?? 0));
  return actions.some((a) => a.action_type === 'lead')
    ? value('lead')
    : value('onsite_conversion.lead_grouped') + value('offsite_conversion.fb_pixel_lead');
}

const rowSchema = z.object({
  account_id: idString.optional(),
  campaign_id: idString.optional(),
  adset_id: idString.optional(),
  ad_id: idString.optional(),
  date_start: day,
  spend: decimalText.default('0'),
  impressions: count.default(0),
  reach: count.default(0),
  clicks: count.default(0),
  inline_link_clicks: count.default(0),
  ctr: decimalText.default('0'),
  cpm: decimalText.default('0'),
  frequency: decimalText.default('0'),
  actions: actionsSchema,
});

const ID_FIELD = {
  account: 'account_id',
  campaign: 'campaign_id',
  adset: 'adset_id',
  ad: 'ad_id',
} as const;
const NUMBERS = 'spend,impressions,reach,clicks,inline_link_clicks,ctr,cpm,frequency,actions';

const inIds = (field: string, ids: readonly string[]) =>
  JSON.stringify([{ field, operator: 'IN', value: ids }]);

/**
 * One row per object and day with delivery; `wholePeriod`: one row per object for all days together (reach
 * and frequency cannot be added up from days). `campaignIds`: only these; not for `account`.
 */
export async function readInsights(
  client: Pick<MetaClient, 'getAll'>,
  token: string,
  adAccountId: string,
  query: {
    level: InsightsLevel;
    since: string;
    until: string;
    currency: string;
    campaignIds?: readonly string[];
    wholePeriod?: boolean;
  },
): Promise<InsightsRow[]> {
  const { level, since, until, currency } = query;
  const ids =
    level === 'account'
      ? ID_FIELD.account
      : [...new Set([ID_FIELD.campaign, ID_FIELD[level]])].join(',');
  const items = await client.getAll(token, `act_${adAccountId}/insights`, {
    level,
    fields: `${ids},${NUMBERS}`,
    time_range: JSON.stringify({ since, until }),
    ...(query.wholePeriod === true ? {} : { time_increment: 1 }),
    ...(level === 'account' || query.campaignIds === undefined
      ? {}
      : { filtering: inIds('campaign.id', query.campaignIds) }),
    limit: 200,
  });
  return items.map((item) => {
    const parsed = rowSchema.safeParse(item);
    const objectId = parsed.data?.[ID_FIELD[level]] ?? (level === 'account' ? adAccountId : null);
    // A row we cannot read must not make the spend look lower than it is.
    if (!parsed.success || objectId === null) throw unclear();
    const row = parsed.data;
    return {
      objectId,
      campaignId: level === 'account' ? null : (row.campaign_id ?? null),
      date: row.date_start,
      spendMinor: minorFromDecimal(row.spend, currency),
      impressions: row.impressions,
      reach: row.reach,
      clicks: row.clicks,
      linkClicks: row.inline_link_clicks,
      leads: leadsOf(row.actions),
      ctr: row.ctr,
      cpmMinor: minorFromDecimal(row.cpm, currency),
      frequency: row.frequency,
    };
  });
}

// ---- What our campaigns look like on Meta now ------------------------------------------------------------

const budget = z
  .union([z.string().regex(/^\d+$/), z.number().int().nonnegative()])
  .transform(Number)
  .nullish()
  .transform((n) => (n === undefined || n === 0 ? null : n));
/** `2026-12-31T18:30:00+0000`; Meta gives 1970 or nothing for "no end". */
const time = z
  .string()
  .nullish()
  .transform((text) => {
    const at = text === null || text === undefined ? NaN : Date.parse(text);
    return Number.isNaN(at) || at <= 0 ? null : new Date(at);
  });
const common = {
  id: idString,
  status: z.string(),
  effective_status: z.string(),
};
const campaignNode = z.object({
  ...common,
  name: z.string(),
  daily_budget: budget,
  lifetime_budget: budget,
});
const adSetNode = z.object({
  ...common,
  daily_budget: budget,
  lifetime_budget: budget,
  end_time: time,
});
const adNode = z.object(common);
export type LiveCampaign = z.output<typeof campaignNode>;
export type LiveAdSet = z.output<typeof adSetNode>;
export type LiveAd = z.output<typeof adNode>;

export interface LiveCampaigns {
  campaigns: Map<string, LiveCampaign>;
  adSets: Map<string, LiveAdSet>;
  ads: Map<string, LiveAd>;
}

const CAMPAIGN_FIELDS = 'id,name,status,effective_status,daily_budget,lifetime_budget';

/** These campaigns with their ad sets and ads: three calls, however many campaigns there are. */
export async function readLiveCampaigns(
  client: Pick<MetaClient, 'getAll'>,
  token: string,
  adAccountId: string,
  campaignIds: readonly string[],
): Promise<LiveCampaigns> {
  async function list<T extends z.ZodType<{ id: string }>>(
    edge: string,
    fields: string,
    filterField: string,
    schema: T,
  ): Promise<Map<string, z.output<T>>> {
    const items = await client.getAll(token, `act_${adAccountId}/${edge}`, {
      fields,
      filtering: inIds(filterField, campaignIds),
      limit: 200,
    });
    return new Map(
      items.map((item) => {
        const parsed = schema.safeParse(item);
        if (!parsed.success) throw unclear();
        return [parsed.data.id, parsed.data];
      }),
    );
  }
  return {
    campaigns: await list('campaigns', CAMPAIGN_FIELDS, 'id', campaignNode),
    adSets: await list(
      'adsets',
      'id,status,effective_status,daily_budget,lifetime_budget,end_time',
      'campaign.id',
      adSetNode,
    ),
    ads: await list('ads', 'id,status,effective_status', 'campaign.id', adNode),
  };
}

/** One campaign by its ID: lists leave out deleted and archived ones. Null: Meta does not know it any more. */
export async function readLiveCampaign(
  client: Pick<MetaClient, 'get'>,
  token: string,
  adAccountId: string,
  campaignId: string,
): Promise<LiveCampaign | null> {
  let body: unknown;
  try {
    body = await client.get(token, campaignId, { fields: CAMPAIGN_FIELDS }, { adAccountId });
  } catch (error) {
    if (error instanceof MetaApiError && error.kind === 'unknown' && error.info.code === 100) {
      return null;
    }
    throw error;
  }
  const parsed = campaignNode.safeParse(body);
  if (!parsed.success) throw unclear();
  return parsed.data;
}
