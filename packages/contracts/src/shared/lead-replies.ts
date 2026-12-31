/**
 * The instant reply to a new lead (V1 plan 3.1; Week 7; D44). Used by the backend and the WhatsApp and email modules
 * (docs/api/week-7-contract-answers.md).
 *
 * Base: /api/v1/businesses/{businessId}
 * GET   …/lead-response/settings                                              → leadResponseSettingsSchema   (any member)
 * PATCH …/lead-response/settings   updateLeadResponseSettingsRequestSchema    → leadResponseSettingsSchema   (Owner, Admin)
 */
import { z } from 'zod';

/** In the order they are tried: email only when WhatsApp is not possible. */
export const LEAD_REPLY_CHANNELS = ['whatsapp', 'email'] as const;
export type LeadReplyChannel = (typeof LEAD_REPLY_CHANNELS)[number];

/** Why a contact gets no instant reply on a channel. */
export const LEAD_REPLY_INELIGIBLE_REASONS = [
  /** No such contact in this business, deleted, or its data is being erased. */
  'not_found',
  'no_phone',
  'no_email',
  /** No consent for this channel was ever recorded. */
  'no_consent',
  'withdrawn',
  /** An Owner paused AI, and instant replies are not on the list of what goes on. */
  'ai_paused',
  /** The approval policy does not let it run by itself. */
  'needs_approval',
  /** The contact got an instant reply a short while ago (LEAD_REPLY_RETURNING_HOURS). */
  'replied_recently',
  /** No module sends on this channel yet. */
  'no_sender',
  'no_template',
] as const;
export type LeadReplyIneligibleReason = (typeof LEAD_REPLY_INELIGIBLE_REASONS)[number];

/** What else can keep a lead from getting its reply; stored with it. */
export const LEAD_REPLY_SKIP_REASONS = [
  ...LEAD_REPLY_INELIGIBLE_REASONS,
  /** The channel cannot reach this person, e.g. the number is not on WhatsApp. */
  'undeliverable',
  /** The lead is too old for an instant reply (LEAD_REPLY_MAX_AGE_HOURS). */
  'too_late',
] as const;
export type LeadReplySkipReason = (typeof LEAD_REPLY_SKIP_REASONS)[number];

export type LeadReplyEligibility =
  { eligible: true; reason: null } | { eligible: false; reason: LeadReplyIneligibleReason };

/** V1 plan 3.1: a new lead gets its message within a minute. */
export const LEAD_REPLY_TARGET_MS = 60_000;
/** A reply that could not be sent for this long is not sent any more. */
export const LEAD_REPLY_MAX_AGE_HOURS = 24;

/** Business setting `lead_reply.returning_contact`: at most one instant reply per contact in this many hours. */
export const leadReplyReturningSchema = z.object({ hours: z.int().min(1).max(720) });
/** Raja to confirm. */
export const LEAD_REPLY_RETURNING_HOURS = 24;

/** Business setting `lead_reply.follow_up_reminder`: remind the team when a lead is still New; null: never. */
export const leadFollowUpReminderSchema = z.object({ hours: z.int().min(1).max(168).nullable() });
export const LEAD_FOLLOW_UP_HOURS = 2;

/**
 * Business setting `lead_reply.quiet_hours`: the reminder waits for the Business Brain's next opening time when it would come
 * while the business is closed. The alert of a new lead and the reply to the customer never wait.
 */
export const leadQuietHoursSchema = z.object({ enabled: z.boolean() });

export const leadResponseSettingsSchema = z.strictObject({
  /** The same contact gets the next instant reply after this many hours at the earliest. */
  replyAgainAfterHours: leadReplyReturningSchema.shape.hours,
  /** The team is reminded when a lead is still New after this many hours; null: never. */
  remindAfterHours: leadFollowUpReminderSchema.shape.hours,
  /** Reminders wait for the opening hours. Without opening hours in the Business Brain nothing waits. */
  quietHours: leadQuietHoursSchema.shape.enabled,
});
export type LeadResponseSettings = z.infer<typeof leadResponseSettingsSchema>;
/** Only what changes. */
export const updateLeadResponseSettingsRequestSchema = leadResponseSettingsSchema
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), {
    error: 'Send at least one setting.',
  });
export type UpdateLeadResponseSettingsRequest = z.infer<
  typeof updateLeadResponseSettingsRequestSchema
>;
