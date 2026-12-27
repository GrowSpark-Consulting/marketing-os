/**
 * What the JSON columns of `campaign_drafts` hold (D26), validated with Zod on every read and write,
 * and what the campaigns already submitted plan to spend (D27).
 */
import {
  adSetStepDataSchema,
  campaignStepDataSchema,
  CAMPAIGN_STEP_ISSUE_CODES,
  CAMPAIGN_STEP_STATUSES,
  CAMPAIGN_STEP_WARNING_CODES,
} from '@marketing-os/contracts';
import { zonedInstant } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { z } from 'zod';
import type { PlannedBudget } from '../ad-spend.js';

const isoDate = z.iso.datetime({ offset: false });

export const storedAdSetSchema = adSetStepDataSchema.omit({ startsAtUtc: true, endsAtUtc: true });
export const storedStepsSchema = z.object({
  campaign: z.object({ data: campaignStepDataSchema, savedAt: isoDate }).optional(),
  ad_set: z.object({ data: storedAdSetSchema, savedAt: isoDate }).optional(),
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
  minimumBudget: storedMinimumSchema.nullish(),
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
 * both be promised the same money. Day 19 adds the published campaigns' own state here.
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
    select: { steps: true, adAccountTimezone: true, updatedAt: true },
  });
  return rows.flatMap((row) => {
    // A row that cannot be read must not make the sum too low: the parse error stops the action.
    const budget = budgetOf(
      storedStepsSchema.parse(row.steps),
      row.adAccountTimezone,
      row.updatedAt,
    );
    return budget === null ? [] : [budget];
  });
}
