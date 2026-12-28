/**
 * The monthly ad spend limit and the spend guardrails (Week 3 plan day 18; V1 plan 3.1, 9.7; D27).
 *
 * Base: /api/v1/businesses/{businessId}
 * GET …/connections/meta/ad-accounts/{adAccountId}/spend-limit                             → adSpendLimitSchema (any member)
 * PUT …/connections/meta/ad-accounts/{adAccountId}/spend-limit   updateAdSpendLimitRequestSchema → adSpendLimitSchema (Owner, Admin: business.settings)
 *
 * - `{adAccountId}` is our asset ID of an ad account (Connected Accounts). The limit belongs to that ad
 *   account and is in ITS currency; nothing is ever converted.
 * - `limit` is null until an Owner or Admin sets it, and nothing can be published before that. Show
 *   `suggestion` pre-filled then, and let them confirm: a suggestion is never used by itself.
 * - It survives disconnecting: connecting the same ad account again finds its limit.
 *
 * The rules themselves are in the action gateway, so every path meets them (the wizard, the AI, an API
 * call). Publishing or raising a budget past the limit is refused with 409 CONFLICT and
 * `details` = adSpendConflictDetailsSchema; show the error's `message`, it is plain English.
 *
 * Errors of these two routes: 400 VALIDATION_ERROR (`details.issues[].code`: AD_SPEND_LIMIT_REFUSED_CODES),
 * 401, 403 FORBIDDEN (PUT as Editor or Viewer), 404 (not an ad account of this business).
 */
import { z } from 'zod';
import { activityActorSchema } from './activity.js';
import { moneySchema } from './money.js';

const isoDate = z.iso.datetime({ offset: false });

export const AD_SPEND_SUGGESTION_SOURCES = [
  /** The onboarding answer "How much do you plan to spend on ads a month?" (Business Brain). */
  'onboarding_monthly_ad_budget',
] as const;

export const adSpendLimitSchema = z.strictObject({
  adAccount: z.strictObject({
    /** Our asset ID. */
    id: z.uuid(),
    externalId: z.string().regex(/^\d{1,32}$/),
    name: z.string(),
    currency: z.string().regex(/^[A-Z]{3}$/),
  }),
  /** The most all campaigns of this ad account may plan to spend in a calendar month; null: not set. */
  limit: moneySchema.nullable(),
  setAt: isoDate.nullable(),
  setBy: activityActorSchema.nullable(),
  /** A value to start from; null when there is nothing to go by (see D27). */
  suggestion: z
    .strictObject({
      limit: moneySchema,
      source: z.enum(AD_SPEND_SUGGESTION_SOURCES),
      /** The answer it comes from, as the user chose it, e.g. "₹10,000 – ₹25,000". */
      basedOn: z.string(),
    })
    .nullable(),
  /**
   * Day 20: what the whole ad account spent this month, from Facebook's numbers; null until the first sync.
   * Owners are told at 80 % and 90 %; at 100 % the ad account's campaigns are paused (D30).
   * Optional since day 20: always sent.
   */
  spentThisMonth: z
    .strictObject({
      /** `2027-01`, in the ad account's timezone. */
      month: z.string().regex(/^\d{4}-\d{2}$/),
      spent: moneySchema,
      /** Of the limit, rounded down; null while none is set. */
      percent: z.int().nonnegative().nullable(),
      syncedAt: isoDate,
    })
    .nullable()
    .optional(),
});
export type AdSpendLimit = z.infer<typeof adSpendLimitSchema>;

export const updateAdSpendLimitRequestSchema = z.strictObject({
  /** In the ad account's currency, above zero. */
  limit: moneySchema,
});
export type UpdateAdSpendLimitRequest = z.infer<typeof updateAdSpendLimitRequestSchema>;

/** `details.issues[].code` of a 400 on PUT (beyond Zod's own). */
export const AD_SPEND_LIMIT_REFUSED_CODES = [
  /** Not the ad account's currency. */
  'other_currency',
  'must_be_above_zero',
] as const;

/** `details.reason` when the gateway refuses an ad action (409 CONFLICT). */
export const AD_SPEND_CONFLICT_REASONS = [
  /** No limit yet for this ad account: an Owner or Admin sets it first. */
  'monthly_spend_limit_not_set',
  /**
   * What the ad account spent this month (day 20), and what its campaigns plan to spend, would pass the
   * limit; or the limit is used up already.
   */
  'monthly_spend_limit_exceeded',
] as const;
export type AdSpendConflictReason = (typeof AD_SPEND_CONFLICT_REASONS)[number];

export const adSpendConflictDetailsSchema = z.strictObject({
  reason: z.enum(AD_SPEND_CONFLICT_REASONS),
  adAccountExternalId: z.string(),
  /** The month that would pass the limit most, `2027-01`. The amounts are null when no limit is set. */
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .nullable(),
  limit: moneySchema.nullable(),
  /** What all campaigns, this one included, plan to spend in that month. */
  planned: moneySchema.nullable(),
  over: moneySchema.nullable(),
});
export type AdSpendConflictDetails = z.infer<typeof adSpendConflictDetailsSchema>;
