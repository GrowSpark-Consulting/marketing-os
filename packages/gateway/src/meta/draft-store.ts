/**
 * What the JSON columns of `campaign_drafts` hold (D26), validated with Zod on every read and write,
 * and what the campaigns already submitted plan to spend (D27).
 */
import {
  adCardSchema,
  adPolicyFlagSchema,
  adSetStepDataSchema,
  adStepDataSchema,
  adVideoSchema,
  campaignStepDataSchema,
  CAMPAIGN_STEP_ISSUE_CODES,
  CAMPAIGN_STEP_STATUSES,
  CAMPAIGN_STEP_WARNING_CODES,
  leadMethodSchema,
} from '@marketing-os/contracts';
import { zonedInstant } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { z } from 'zod';
import type { PlannedBudget } from '../ad-spend.js';
import { landingPageCheckSchema } from './landing-page.js';

const isoDate = z.iso.datetime({ offset: false });

export const storedAdSetSchema = adSetStepDataSchema.omit({ startsAtUtc: true, endsAtUtc: true });
/** Step 3: where an image or video is on its way to Meta is not the draft's (meta_ad_images, meta_ad_videos). */
export const storedAdSchema = adStepDataSchema.extend({
  cards: z.array(adCardSchema.omit({ imageStatus: true })),
  // Not in a draft saved before day 22.
  video: adVideoSchema.pick({ mediaId: true, thumbnail: true }).nullable().default(null),
});
/** Step 4: the form by our ID. */
export const storedLeadCollectionSchema = z.strictObject({
  method: leadMethodSchema.nullable(),
  leadFormId: z.uuid().nullable(),
  landingPageUrl: z.string().nullable(),
});
export const storedStepsSchema = z.object({
  campaign: z.object({ data: campaignStepDataSchema, savedAt: isoDate }).optional(),
  ad_set: z.object({ data: storedAdSetSchema, savedAt: isoDate }).optional(),
  ad: z.object({ data: storedAdSchema, savedAt: isoDate }).optional(),
  lead_collection: z.object({ data: storedLeadCollectionSchema, savedAt: isoDate }).optional(),
});
export type StoredSteps = z.infer<typeof storedStepsSchema>;

const storedCheckSchema = z.object({
  status: z.enum(CAMPAIGN_STEP_STATUSES),
  issues: z.array(
    z.object({ path: z.string(), code: z.enum(CAMPAIGN_STEP_ISSUE_CODES), message: z.string() }),
  ),
  warnings: z.array(
    z.object({ path: z.string(), code: z.enum(CAMPAIGN_STEP_WARNING_CODES), message: z.string() }),
  ),
});
const storedMinimumSchema = z.object({
  impressionsMinor: z.int().nonnegative(),
  highFrequencyMinor: z.int().nonnegative(),
  checkedAt: isoDate,
});
export type StoredMinimum = z.infer<typeof storedMinimumSchema>;
export const storedValidationSchema = z.object({
  campaign: storedCheckSchema.optional(),
  ad_set: storedCheckSchema.optional(),
  ad: storedCheckSchema.optional(),
  lead_collection: storedCheckSchema.optional(),
  minimumBudget: storedMinimumSchema.nullish(),
  /** The AI's last look at the ad's texts, and which texts those were (ad-rules.ts). */
  policyCheck: z
    .object({
      checkedAt: isoDate,
      textsHash: z.string(),
      flags: z.array(adPolicyFlagSchema),
    })
    .nullish(),
  /** Whether the landing page of step 4 opened, and which address that was. */
  landingPage: landingPageCheckSchema.nullish(),
});
export type StoredValidation = z.infer<typeof storedValidationSchema>;

/** The budget of a draft's steps 1 and 2; null while either half is missing. */
export function budgetOf(
  steps: StoredSteps,
  timezone: string,
  /** When it starts if the draft names no start: as soon as it is published. */
  startsBy: Date,
): (PlannedBudget & { currency: string }) | null {
  const { budgetType } = steps.campaign?.data ?? { budgetType: null };
  const { budget, startsAt, endsAt } = steps.ad_set?.data ?? {
    budget: null,
    startsAt: null,
    endsAt: null,
  };
  if (budgetType === null || budget === null) return null;
  return {
    amountMinor: budget.amountMinor,
    currency: budget.currency,
    type: budgetType,
    start: startsAt === null ? startsBy : zonedInstant(startsAt, timezone),
    end: endsAt === null ? null : zonedInstant(endsAt, timezone),
    timezone,
  };
}

/**
 * The budgets of the ad account's submitted campaigns, `exceptDraftId` left out. Submitted counts from
 * the submit on, also while the campaign waits for approval, so two campaigns waiting at once cannot
 * both be promised the same money. A start that was moved, or a campaign that was switched on later, is
 * the campaign's own (day 19); a draft that opened again (not approved, deleted) no longer counts.
 * Day 20: the campaign's own budget and end count, as they are on Meta. A paused or ended one plans nothing
 * (what it spent is in the actual spend), unless it is being resumed; a new budget counts from the moment it
 * is asked for.
 */
export async function submittedBudgets(
  db: Pick<TenantTransaction, 'campaignDraft'>,
  adAccountExternalId: string,
  exceptDraftId: string | null,
): Promise<PlannedBudget[]> {
  const rows = await db.campaignDraft.findMany({
    where: {
      adAccountExternalId,
      status: 'submitted',
      deletedAt: null,
      ...(exceptDraftId === null ? {} : { id: { not: exceptDraftId } }),
    },
    select: {
      steps: true,
      adAccountTimezone: true,
      updatedAt: true,
      campaigns: {
        where: { status: { notIn: ['deleted', 'not_approved'] } },
        select: {
          status: true,
          budgetMinor: true,
          budgetType: true,
          startsAt: true,
          endsAt: true,
          activatedAt: true,
          changeKind: true,
          changeStatus: true,
          changeBudgetMinor: true,
        },
        orderBy: { id: 'desc' },
        take: 1,
      },
    },
  });
  return rows.flatMap((row) => {
    // A row that cannot be read must not make the sum too low: the parse error stops the action.
    const budget = budgetOf(
      storedStepsSchema.parse(row.steps),
      row.adAccountTimezone,
      row.updatedAt,
    );
    if (budget === null) return [];
    const campaign = row.campaigns[0];
    if (campaign === undefined) return [budget];
    const changing = campaign.changeStatus === 'in_progress' ? campaign.changeKind : null;
    if (campaign.status === 'ended') return [];
    if (campaign.status === 'paused' && changing !== 'resume') return [];
    const own = Number(campaign.budgetMinor);
    return [
      {
        amountMinor:
          changing === 'budget' ? Math.max(own, Number(campaign.changeBudgetMinor ?? 0)) : own,
        type: campaign.budgetType,
        start: campaign.startsAt ?? campaign.activatedAt ?? budget.start,
        end: campaign.endsAt,
        timezone: row.adAccountTimezone,
      },
    ];
  });
}
