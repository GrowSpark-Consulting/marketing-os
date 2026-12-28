/**
 * Campaigns: a submitted draft on its way to Meta, and after (Week 3 plan day 19; V1 plan 3.1 steps 5 and
 * 6, 9.7; D29). Contract first, for Developer B's review and publish screens. Day 20 adds the campaign
 * list's numbers, pause, resume and budget changes.
 *
 * Base: /api/v1/businesses/{businessId}
 * POST …/campaign-drafts/{draftId}/submit            submitCampaignDraftRequestSchema → 202 campaignSchema (Owner, Admin, Editor: drafts.write)
 * GET  …/campaigns                                   ?cursor&limit&status → campaignListSchema (any member)
 * GET  …/campaigns/{campaignId}                      → campaignSchema   (any member): the publish status
 * POST …/campaigns/{campaignId}/retry                no body → 202 campaignSchema (drafts.write)
 * POST …/campaigns/{campaignId}/delete-created       no body → 202 campaignSchema (drafts.write)
 * POST …/campaigns/{campaignId}/recheck-payment      no body → 200 campaignSchema (drafts.write)
 *
 * Submitting
 * - The checklist runs again (the landing page is opened once more). Something fails: 409
 *   `checklist_not_ready` with the failed items in `details.items`. Two things do not stop a submit: a
 *   missing payment method (the campaign is built and then waits as `needs_payment_method`) and an image
 *   still on its way to Facebook (`waiting_for_images`).
 * - Over the monthly spend limit, or none set: 409 with adSpendConflictDetailsSchema (ad-spend.ts).
 * - An Owner's or Admin's submit is approved by themselves and starts at once (`publishing`). An Editor's
 *   waits in the Approvals inbox (`waiting_for_approval`, `approval.id`).
 * - The draft is `submitted` from then on and cannot be changed. It opens again when the approval is
 *   rejected, cancelled or expires, and when what was created is deleted. A new submit makes a new campaign.
 * - Submitting twice gives the same campaign back; it is published once.
 *
 * After that
 * - Work goes on in the background: read the campaign every few seconds while `inProgress` is true.
 * - Everything is made paused on Facebook, in the order of `progress`. Only a complete campaign is ever
 *   switched on, as the last step.
 * - Show `statusText`, and `problem` when it is not null: `message` and `nextStep` are plain English.
 * - Offer only what `actions` allows.
 * - `needs_payment_method`: open Meta's own payment window for `adAccount.externalId`, then call
 *   recheck-payment. Card details never come to us.
 * - A start date in the future: `scheduled`, with its task in Scheduled Tasks (`scheduledTaskId`). Moving it
 *   there runs the spend limit and the approval rules again.
 *
 * Idempotency-Key (D15) on submit, retry and delete-created.
 * Errors: 400, 401, 403 FORBIDDEN (Viewer), 404 (another business, rule 4), 409 CONFLICT
 * (`details.reason`: CAMPAIGN_CONFLICT_REASONS, AD_SPEND_CONFLICT_REASONS, META_CONFLICT_REASONS), 429, 503.
 */
import { z } from 'zod';
import { activityActorSchema } from './activity.js';
import { apiListSchema, paginationQuerySchema } from './api.js';
import { approvalStatusSchema } from './approvals.js';
import { checklistItemSchema } from './campaign-checklist.js';
import { BUDGET_LEVELS, BUDGET_TYPES, campaignGoalSchema } from './campaign-drafts.js';
import { moneySchema } from './money.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });
const metaId = z.string().regex(/^\d{1,32}$/);

export const CAMPAIGN_STATUSES = [
  /** An Owner or Admin has to approve it (Approvals inbox). Nothing is on Facebook yet. */
  'waiting_for_approval',
  /** Being made on Facebook, paused; or being switched on. */
  'publishing',
  /** Its images are still on their way to Facebook; it goes on by itself. */
  'waiting_for_images',
  /** Approved, but publishing is switched off for this workspace. Nothing (more) goes to Facebook. */
  'publishing_off',
  /** A step failed. All that was made is paused: retry, or delete it. */
  'failed',
  /** Complete and paused: the ad account has no payment method. */
  'needs_payment_method',
  /** Complete and paused: a check before switching it on said no (`problem`). */
  'blocked',
  /** Complete and paused until its start date. */
  'scheduled',
  /** Switched on. What Facebook does with it: `delivery`. */
  'active',
  /** What was made is being deleted on Facebook. */
  'deleting',
  /** Deleted on Facebook before it ever ran. The draft is open again. */
  'deleted',
  /** The approval was rejected, cancelled or expired. The draft is open again. */
  'not_approved',
] as const;
export const campaignStatusSchema = z.enum(CAMPAIGN_STATUSES);
export type CampaignStatus = z.infer<typeof campaignStatusSchema>;

/** What a publish does, in this order. */
export const CAMPAIGN_PUBLISH_STEPS = [
  'images',
  'campaign',
  'ad_set',
  'creative',
  'ad',
  /** The last checks, then ad, ad set and campaign switched on. */
  'activate',
] as const;
export const campaignPublishStepSchema = z.enum(CAMPAIGN_PUBLISH_STEPS);
export type CampaignPublishStep = z.infer<typeof campaignPublishStepSchema>;

export const CAMPAIGN_PROBLEM_CODES = [
  'publishing_switched_off',
  /** Facebook refused this step. */
  'meta_refused',
  'meta_budget_too_low',
  'meta_permission_missing',
  'meta_account_restricted',
  'meta_reconnect_required',
  /** Facebook did not answer: we look what is there before trying again. */
  'meta_unavailable',
  'image_refused',
  'image_missing',
  'no_payment_method',
  /** The checklist no longer passes. */
  'checklist_not_ready',
  /** The monthly spend limit no longer allows it (D27). */
  'spend_limit',
  'ad_account_cannot_run',
  /** The end date passed before it could start. */
  'end_date_passed',
  /** The AI asked for this campaign, and AI is paused for the moment. */
  'ai_paused',
  'internal',
] as const;
export const campaignProblemCodeSchema = z.enum(CAMPAIGN_PROBLEM_CODES);
export type CampaignProblemCode = z.infer<typeof campaignProblemCodeSchema>;

/** What Facebook says about the ad (its own review follows after it is switched on). */
export const CAMPAIGN_DELIVERY_STATUSES = [
  'in_review',
  'running',
  'rejected',
  'paused',
  /** Facebook waits for a payment. */
  'payment_needed',
  'with_issues',
  'deleted',
  'unknown',
] as const;
export const campaignDeliveryStatusSchema = z.enum(CAMPAIGN_DELIVERY_STATUSES);
export type CampaignDeliveryStatus = z.infer<typeof campaignDeliveryStatusSchema>;

export const campaignDeliverySchema = z.strictObject({
  status: campaignDeliveryStatusSchema,
  checkedAt: isoDate,
});

export const campaignSummarySchema = z.strictObject({
  id: uuid,
  draftId: uuid,
  name: z.string(),
  status: campaignStatusSchema,
  /** The status in plain English. */
  statusText: z.string(),
  /** Work is going on: read it again in a few seconds. */
  inProgress: z.boolean(),
  goal: campaignGoalSchema,
  adAccount: z.strictObject({
    externalId: metaId,
    name: z.string(),
    currency: z.string(),
    timezone: z.string(),
  }),
  budget: moneySchema,
  budgetType: z.enum(BUDGET_TYPES),
  /** Null: as soon as it is switched on. */
  startsAt: isoDate.nullable(),
  endsAt: isoDate.nullable(),
  /** Null until Facebook was asked. */
  delivery: campaignDeliverySchema.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type CampaignSummary = z.infer<typeof campaignSummarySchema>;
/** Newest first. Day 20 adds results and spend. */
export const campaignListSchema = apiListSchema(campaignSummarySchema);

export const campaignSchema = campaignSummarySchema.extend({
  budgetLevel: z.enum(BUDGET_LEVELS),
  /** Each step of the publish, in order. */
  progress: z.array(
    z.strictObject({
      step: campaignPublishStepSchema,
      /** `failed`: the publish stopped here; a retry goes on from here. */
      status: z.enum(['waiting', 'done', 'failed']),
    }),
  ),
  /** Why it stopped; null when nothing is wrong. */
  problem: z
    .strictObject({
      step: campaignPublishStepSchema,
      code: campaignProblemCodeSchema,
      message: z.string(),
      nextStep: z.string(),
    })
    .nullable(),
  /** What can be done now (the member's role is checked as well). */
  actions: z.strictObject({
    retry: z.boolean(),
    deleteCreated: z.boolean(),
    recheckPayment: z.boolean(),
  }),
  /** Facebook's IDs, as they are saved step by step; null: not made yet. */
  meta: z.strictObject({
    campaignId: metaId.nullable(),
    adSetId: metaId.nullable(),
    creativeId: metaId.nullable(),
    adId: metaId.nullable(),
  }),
  /** The page visitors are sent to, with the tags that lead a lead back to this campaign. */
  destinationUrl: z.string().nullable(),
  requestedBy: activityActorSchema,
  /** Why: always there when the AI asked. */
  reason: z.string().nullable(),
  /** The approval it needed; null when an Owner or Admin submitted it. */
  approval: z.strictObject({ id: uuid, status: approvalStatusSchema }).nullable(),
  /** Who approved it; null while it waits, or when Autopilot ran it. */
  approvedBy: z.strictObject({ userId: uuid, name: z.string().nullable() }).nullable(),
  approvedAt: isoDate.nullable(),
  /** An Owner or Admin submitted it: their own approval. */
  selfApproved: z.boolean(),
  /** The start in Scheduled Tasks, while there is one. */
  scheduledTaskId: uuid.nullable(),
  activatedAt: isoDate.nullable(),
});
export type Campaign = z.infer<typeof campaignSchema>;

/** `reason`: an optional note for the approver. */
export const submitCampaignDraftRequestSchema = z.strictObject({
  reason: z.string().trim().min(1).max(1000).optional(),
});
export type SubmitCampaignDraftRequest = z.infer<typeof submitCampaignDraftRequestSchema>;

export const listCampaignsQuerySchema = paginationQuerySchema.extend({
  cursor: uuid.optional(),
  status: campaignStatusSchema.optional(),
});

/** `details.reason` on a 409 (besides AD_SPEND_CONFLICT_REASONS and META_CONFLICT_REASONS). */
export const CAMPAIGN_CONFLICT_REASONS = [
  /** Something on the checklist fails: `details.items`. */
  'checklist_not_ready',
  /** We cannot send amounts in this ad account's currency yet. */
  'currency_not_supported',
  /** Already submitted, by someone else at the same moment. */
  'draft_submitted',
  /** Not possible in the campaign's status (`details.status`). */
  'campaign_state',
  /** A scheduled start cannot be moved to or after the end of the campaign. */
  'start_after_end',
] as const;
export const campaignConflictReasonSchema = z.enum(CAMPAIGN_CONFLICT_REASONS);

export const checklistConflictDetailsSchema = z.strictObject({
  reason: z.literal('checklist_not_ready'),
  /** Only the items that fail. */
  items: z.array(checklistItemSchema),
});
