/**
 * The actions of the coming modules (Week 6; V1 plan 9.7; D39, D40): registered in the gateway already, so their approval
 * rules exist before the modules do. A module's own routes call `gateway.execute({ type, input, reason })` with these.
 *
 * - Every input names a record of the module and the `version` of it that was on the screen. If it changed since, the answer
 *   is 409 `draft_changed`, also on approve: the approval is then closed (`stale`) and the person asks again.
 * - A broadcast by an Owner or Admin runs only after they confirmed its summary, with the fields `goLiveConfirmationFields`
 *   (website-actions.ts): 409 `confirmation_required` with `details.summary` (broadcastSummarySchema) until then.
 * - Until a module is connected its actions answer 503.
 * - Which ones need an approval: GET …/autonomy (`policy`).
 */
import { z } from 'zod';
import { consentChannelSchema } from './contacts.js';
import { moneySchema } from './money.js';

export const WHATSAPP_BROADCAST_ACTION = 'whatsapp.broadcast';
export const EMAIL_BROADCAST_ACTION = 'email.broadcast';
export const SOCIAL_LIVE_CHANGE_ACTION = 'social.post.publish_live_change';
export const SOCIAL_PLAN_APPROVE_ACTION = 'social.content_plan.approve';
export const BLOG_PLAN_APPROVE_ACTION = 'blog.topic_plan.approve';
export const AUTOMATION_ACTIVATE_ACTION = 'automation.activate';
export const AUTOMATION_AI_EDIT_ACTION = 'automation.ai_edit';

export const MODULE_ACTION_TYPES = [
  WHATSAPP_BROADCAST_ACTION,
  EMAIL_BROADCAST_ACTION,
  SOCIAL_LIVE_CHANGE_ACTION,
  SOCIAL_PLAN_APPROVE_ACTION,
  BLOG_PLAN_APPROVE_ACTION,
  AUTOMATION_ACTIVATE_ACTION,
  AUTOMATION_AI_EDIT_ACTION,
] as const;
export type ModuleActionType = (typeof MODULE_ACTION_TYPES)[number];

const version = z.int().positive();

/** `snapshotId`: from `segments.snapshot(ctx, { segmentId, channel })`: the list of people the approval is about. */
export const broadcastInputSchema = z.strictObject({
  broadcastId: z.uuid(),
  version,
  snapshotId: z.uuid(),
});
export type BroadcastInput = z.infer<typeof broadcastInputSchema>;

/** What an Owner or Admin confirms before a broadcast is sent: `details.summary` of a 409 `confirmation_required`. */
export const broadcastSummarySchema = z.strictObject({
  /** Send it back as `summaryVersion`. It changes when anything below, or the broadcast itself, changes. */
  version: z.string(),
  action: z.enum([WHATSAPP_BROADCAST_ACTION, EMAIL_BROADCAST_ACTION]),
  /** The segment, as it was called when the list of people was made. */
  segmentName: z.string(),
  /** How many people are on that list. Who withdraws consent before it is sent is left out then. */
  recipients: z.int().nonnegative(),
  channel: consentChannelSchema,
  /** What sending to all of them will cost, as the module estimates it; null: nothing. */
  estimatedCost: moneySchema.nullable(),
  /** Null: right away. */
  sendAt: z.iso.datetime({ offset: false }).nullable(),
});
export type BroadcastSummary = z.infer<typeof broadcastSummarySchema>;

/** One post on its own: a change of a published one, or one that its approved plan does not cover. */
export const postLiveChangeInputSchema = z.strictObject({ postId: z.uuid(), version });
export type PostLiveChangeInput = z.infer<typeof postLiveChangeInputSchema>;

export const automationInputSchema = z.strictObject({ automationId: z.uuid(), version });
export type AutomationInput = z.infer<typeof automationInputSchema>;

export const PLAN_KINDS = ['social_content', 'blog_topics'] as const;
export const planKindSchema = z.enum(PLAN_KINDS);
export type PlanKind = z.infer<typeof planKindSchema>;

/**
 * The month (at most 62 days) and the number of posts that are approved in one go. `maxItems`: how many are still to be
 * published; approving a changed plan again starts a new count.
 */
export const planApproveInputSchema = z
  .strictObject({
    planId: z.uuid(),
    version,
    /** The first and last day of the plan, in the business's timezone. */
    startsOn: z.iso.date(),
    endsOn: z.iso.date(),
    maxItems: z.int().min(1).max(500),
  })
  .refine((plan) => plan.startsOn <= plan.endsOn, {
    path: ['endsOn'],
    error: 'The plan ends before it starts',
  })
  .refine((plan) => Date.parse(plan.endsOn) - Date.parse(plan.startsOn) < 62 * 86_400_000, {
    path: ['endsOn'],
    error: 'A plan covers at most 62 days',
  });
export type PlanApproveInput = z.infer<typeof planApproveInputSchema>;

/** Why an item is not covered by its approved plan, so it needs an approval of its own. */
export const PLAN_NOT_COVERED_REASONS = [
  /** The rules do not let this actor publish planned items, e.g. the AI on Manual (GET …/autonomy, `policy`). */
  'needs_approval',
  /** No approval of this plan is in force. */
  'plan_not_approved',
  /** The plan was changed after it was approved: approve it again. */
  'plan_changed',
  /** Planned for a day outside the plan. */
  'outside_dates',
  /** The approved number of items is used up. */
  'too_many_items',
  /** Its content was changed in a way that counts (`materialChanges` of GET …/autonomy). */
  'content_changed',
] as const;
export type PlanNotCoveredReason = (typeof PLAN_NOT_COVERED_REASONS)[number];
