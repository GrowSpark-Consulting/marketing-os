/**
 * Campaigns: a submitted draft on its way to Meta, and after (Week 3 plan day 19; V1 plan 3.1 steps 5 and
 * 6, 9.7; D29). Contract first, for Developer B's review and publish screens. Day 20 (D30) adds the
 * numbers, pause, resume and budget changes.
 *
 * Base: /api/v1/businesses/{businessId}
 * POST …/campaign-drafts/{draftId}/submit            submitCampaignDraftRequestSchema → 202 campaignSchema (Owner, Admin, Editor: drafts.write)
 * GET  …/campaigns                                   ?cursor&limit&status&from&to → campaignListSchema (any member)
 * GET  …/campaigns/{campaignId}                      → campaignSchema   (any member): the publish status
 * POST …/campaigns/{campaignId}/retry                no body → 202 campaignSchema (drafts.write)
 * POST …/campaigns/{campaignId}/delete-created       no body → 202 campaignSchema (drafts.write)
 * POST …/campaigns/{campaignId}/recheck-payment      no body → 200 campaignSchema (drafts.write)
 * POST …/campaigns/{campaignId}/pause                no body → 202 campaignSchema (drafts.write)
 * POST …/campaigns/{campaignId}/resume               no body → 202 campaignSchema (drafts.write)
 * PUT  …/campaigns/{campaignId}/budget               updateCampaignBudgetRequestSchema → 202 campaignSchema (drafts.write)
 * POST …/campaigns/pause-all                         pauseAllCampaignsRequestSchema → 202 pauseAllCampaignsResponseSchema (Owner, Admin)
 *
 * Submitting
 * - The checklist runs again (the landing page is opened once more). Something fails: 409
 *   `checklist_not_ready` with the failed items in `details.items`. Two things do not stop a submit: a
 *   missing payment method (the campaign is built and then waits as `needs_payment_method`) and an image
 *   or video still on its way to Facebook (`waiting_for_images`; `statusText` says which).
 * - Over the monthly spend limit, or none set: 409 with adSpendConflictDetailsSchema (ad-spend.ts).
 * - An Owner's or Admin's submit is approved by themselves and starts at once (`publishing`). An Editor's
 *   waits in the Approvals inbox (`waiting_for_approval`, `approval.id`).
 * - The draft is `submitted` from then on and cannot be changed. It opens again when the approval is
 *   rejected, cancelled or expires, and when what was created is deleted. A new submit makes a new campaign.
 * - Submitting twice gives the same campaign back; it is published once.
 * - Send `version` of the draft that was on the screen (day 21). It was changed since: 409 `draft_changed`;
 *   load it again and show it. The same reason on approve: what would be published is no longer what was
 *   asked for (approvals.ts, `stale`).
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
 * While it runs (day 20)
 * - Pause, resume and budget go to Facebook in the background: `change` says what is under way
 *   (`in_progress`, with `inProgress` true) or did not work (`failed`, with `message` and `nextStep`). The
 *   status and budget shown are always what is true on Facebook, so they change when it is done.
 * - Pause: at once, for every member who may write drafts, also when publishing is switched off. A pause
 *   overrides a resume or budget change under way. Only a pause the AI asked for waits for approval.
 * - Resume: the monthly limit, payment and the checklist items that can have changed are checked again.
 * - Budget: a cut goes through. A raise of more than 20 % or more than ₹2,000 since the day began (D27, D39; both
 *   are settings) needs an Owner or Admin; an Editor's then waits: `pendingApproval` is set and the budget stays as it is until it is approved.
 * - Pause all: every running campaign, those being published, and starts still to come; of one ad account
 *   or of all. Nothing to pause is no error (`campaignIds` empty).
 * - `pausedReason` `monthly_limit`: the system paused it. Raise the limit (or wait for the new month), then
 *   resume: nothing is switched on by itself.
 * - Changes made in Meta Ads Manager are taken over within 15 minutes (`outsideChange`: show a badge).
 * - `results` counts whole days in the ad account's timezone, `from` and `to` included; without them,
 *   everything so far. They change the numbers, never which campaigns are listed.
 *
 * On hold (day 21, D31)
 * - "Pause all" and the monthly limit put every campaign they stop on hold: `hold` says what did it, who,
 *   when and why. A pause of one campaign does not.
 * - So does an Owner or Admin who pauses or cancels a start still to come in Scheduled Tasks (D48): `kind` is
 *   `pause_all` for now, `reason` says what happened. Resuming or running that task there lifts it, for them.
 * - While `hold` is set, Retry, a resume by an Editor and everything the AI asks for answer 409
 *   `campaign_on_hold`, and approvals asked for before it can no longer resume it.
 * - Only an Owner or Admin lifts it, with …/resume (`actions.resume`), whatever the status is: a paused
 *   campaign runs again, one stopped while it was being made goes on, a start still to come is planned
 *   again. All checks run first; the hold goes when they passed. Not in Scheduled Tasks: resume, run now and
 *   retry of a held start answer 409 `campaign_on_hold` there; it can be moved.
 * - `active` and on hold: the pause did not reach Facebook, or it was switched on in Ads Manager.
 * - `monthly_limit`: only once the limit is raised or the new month began; before that 409
 *   `campaign_on_hold` too.
 * - Pausing, deleting what was made and changing the budget stay possible for members.
 *
 * Idempotency-Key (D15) on submit, retry, delete-created, pause, resume, budget and pause-all.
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
/** `campaignDraftSchema.version`. */
const draftVersion = z.int().positive();

export const CAMPAIGN_STATUSES = [
  /** An Owner or Admin has to approve it (Approvals inbox). Nothing is on Facebook yet. */
  'waiting_for_approval',
  /** Being made on Facebook, paused; or being switched on. */
  'publishing',
  /** Its images or its video (day 22) are not ready at Facebook yet; it goes on by itself. */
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
  /** Day 20. It ran and is paused: `pausedReason`. */
  'paused',
  /** Day 20. Its end date passed, or it was deleted or archived in Ads Manager. */
  'ended',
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
  /** The images, or the video and its thumbnail (day 22). */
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
  /** Day 22. Facebook could not use the video, or it breaks a rule. */
  'video_failed',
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
  /** Day 20. "Pause all campaigns" stopped it before it was switched on. */
  'stopped_by_pause',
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

// ---- Day 20: after it is switched on (D30) ---------------------------------------------------------------

export const CAMPAIGN_PAUSE_REASONS = [
  'person',
  /** The AI asked, and it was approved. */
  'ai',
  /** The ad account reached its monthly spend limit: the system paused it. */
  'monthly_limit',
  /** In Meta Ads Manager. */
  'outside',
] as const;
export const campaignPauseReasonSchema = z.enum(CAMPAIGN_PAUSE_REASONS);
export type CampaignPauseReason = z.infer<typeof campaignPauseReasonSchema>;

export const CAMPAIGN_CHANGES = ['pause', 'resume', 'budget'] as const;
export const campaignChangeKindSchema = z.enum(CAMPAIGN_CHANGES);
export type CampaignChangeKind = z.infer<typeof campaignChangeKindSchema>;

/** What the sync can find changed in Ads Manager. */
export const CAMPAIGN_OUTSIDE_FIELDS = ['name', 'status', 'budget', 'end_date'] as const;
export const campaignOutsideFieldSchema = z.enum(CAMPAIGN_OUTSIDE_FIELDS);
export type CampaignOutsideField = z.infer<typeof campaignOutsideFieldSchema>;

export const campaignChangeSchema = z.strictObject({
  kind: campaignChangeKindSchema,
  status: z.enum(['in_progress', 'failed']),
  /** For `budget`: the new budget. */
  budget: moneySchema.nullable(),
  /** Why it failed and what to do; null while it is under way. */
  message: z.string().nullable(),
  nextStep: z.string().nullable(),
});

export const campaignResultsSchema = z.strictObject({
  spent: moneySchema,
  leads: z.int().nonnegative(),
  /** `spent` / `leads`, rounded to the smallest unit; null without leads. */
  costPerLead: moneySchema.nullable(),
  /** The last time Facebook's numbers were read; null: not yet. */
  syncedAt: isoDate.nullable(),
});
export type CampaignResults = z.infer<typeof campaignResultsSchema>;

export const CAMPAIGN_WARNING_CODES = [
  /** No spending limit is set in Meta itself. */
  'no_account_spending_limit',
  'monthly_limit_near',
  /** Reached: its running campaigns are paused. */
  'monthly_limit_reached',
] as const;
export const campaignWarningSchema = z.strictObject({
  code: z.enum(CAMPAIGN_WARNING_CODES),
  adAccount: z.strictObject({ externalId: metaId, name: z.string() }),
  message: z.string(),
  nextStep: z.string(),
});
export type CampaignWarning = z.infer<typeof campaignWarningSchema>;

/** Day 21 (D31). What put a campaign on hold. */
export const CAMPAIGN_HOLD_KINDS = [
  /** "Pause all campaigns". */
  'pause_all',
  /** The ad account reached its monthly spend limit. */
  'monthly_limit',
] as const;
export const campaignHoldKindSchema = z.enum(CAMPAIGN_HOLD_KINDS);
export type CampaignHoldKind = z.infer<typeof campaignHoldKindSchema>;

export const campaignHoldSchema = z.strictObject({
  kind: campaignHoldKindSchema,
  at: isoDate,
  /** `system` for the monthly limit. */
  by: activityActorSchema,
  /** Plain English: why, and what lifts it. */
  reason: z.string(),
});
export type CampaignHold = z.infer<typeof campaignHoldSchema>;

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
  // Day 20. Optional since day 20: always sent.
  results: campaignResultsSchema.optional(),
  /** Set only while `paused`. */
  pausedReason: campaignPauseReasonSchema.nullable().optional(),
  /** The change under way, or the last one when it failed; null: none. */
  change: campaignChangeSchema.nullable().optional(),
  /** A change that waits for an Owner or Admin. */
  pendingApproval: z
    .strictObject({ id: uuid, change: campaignChangeKindSchema })
    .nullable()
    .optional(),
  /** The last change found that was made in Ads Manager; null: never. */
  outsideChange: z
    .strictObject({ at: isoDate, fields: z.array(campaignOutsideFieldSchema) })
    .nullable()
    .optional(),
  /** Day 21: only an Owner or Admin can start it again; null: not on hold. Optional: always sent. */
  hold: campaignHoldSchema.nullable().optional(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type CampaignSummary = z.infer<typeof campaignSummarySchema>;
/** Newest first. `warnings`: per ad account with campaigns; show them above the list. */
export const campaignListSchema = apiListSchema(campaignSummarySchema).extend({
  warnings: z.array(campaignWarningSchema).optional(),
});

const campaignPart = {
  id: uuid,
  name: z.string(),
  /** Null: not made on Facebook yet. */
  metaId: metaId.nullable(),
  delivery: campaignDeliveryStatusSchema.nullable(),
  results: campaignResultsSchema,
};
export const campaignAdSetSchema = z.strictObject({
  ...campaignPart,
  ads: z.array(z.strictObject(campaignPart)),
});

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
    // Day 20.
    pause: z.boolean().optional(),
    resume: z.boolean().optional(),
    editBudget: z.boolean().optional(),
  }),
  /** Day 20: its ad sets and ads with their numbers. Optional since day 20: always sent. */
  adSets: z.array(campaignAdSetSchema).optional(),
  warnings: z.array(campaignWarningSchema).optional(),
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
  /** `version` of the draft as it was shown; 409 `draft_changed` if it is another, 400 without it. */
  version: draftVersion,
});
/** The same schema: the name the web app imports, from when `version` was optional in the shared type. */
export const submitCampaignDraftServerSchema = submitCampaignDraftRequestSchema;
export type SubmitCampaignDraftRequest = z.infer<typeof submitCampaignDraftRequestSchema>;

const resultDays = {
  /** Days in the ad account's timezone, both included: which days `results` counts. */
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
};
const inOrder = (q: { from?: string | undefined; to?: string | undefined }) =>
  q.from === undefined || q.to === undefined || q.from <= q.to;
const inOrderIssue = { path: ['to'], message: '`to` must not be before `from`.' };
export const listCampaignsQuerySchema = paginationQuerySchema
  .extend({ cursor: uuid.optional(), status: campaignStatusSchema.optional(), ...resultDays })
  .refine(inOrder, inOrderIssue);
export const getCampaignQuerySchema = z.object(resultDays).refine(inOrder, inOrderIssue);

export const updateCampaignBudgetRequestSchema = z.strictObject({
  /** The new budget, in the ad account's currency: a day, or in total, as the campaign's budget is. */
  budget: moneySchema.refine((m) => m.amountMinor > 0, 'Set a budget above zero.'),
});
export type UpdateCampaignBudgetRequest = z.infer<typeof updateCampaignBudgetRequestSchema>;

export const pauseAllCampaignsRequestSchema = z.strictObject({
  /** Meta's ID, as in `adAccount.externalId`; left out: every ad account. */
  adAccountExternalId: metaId.optional(),
});
export const pauseAllCampaignsResponseSchema = z.strictObject({
  /** The campaigns that are being paused or stopped. */
  campaignIds: z.array(uuid),
});
export type PauseAllCampaignsResponse = z.infer<typeof pauseAllCampaignsResponseSchema>;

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
  /** Day 20. Another resume or budget change is under way. */
  'change_in_progress',
  /** Day 20. Another change waits in the Approvals inbox. */
  'change_pending',
  /** Day 20. The budget was changed meanwhile: reload. */
  'budget_changed',
  /** A scheduled start cannot be moved to or after the end of the campaign. */
  'start_after_end',
  /** Day 21. On hold (`hold`): an Owner or Admin has to resume it. */
  'campaign_on_hold',
  /** Day 21. The draft, or what it would publish, changed since it was shown or sent for approval. */
  'draft_changed',
] as const;
export const campaignConflictReasonSchema = z.enum(CAMPAIGN_CONFLICT_REASONS);

export const checklistConflictDetailsSchema = z.strictObject({
  reason: z.literal('checklist_not_ready'),
  /** Only the items that fail. */
  items: z.array(checklistItemSchema),
});
