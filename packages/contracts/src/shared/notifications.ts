/**
 * Notifications: the bell and its panel (Week 1 plan day 6). Requested by Developer B
 * (apps/web/docs/contract-requests/approvals-notifications-activity.md, §2).
 *
 * GET  /api/v1/businesses/{businessId}/notifications               ?cursor&limit&unread → notificationListSchema
 * GET  /api/v1/businesses/{businessId}/notifications/unread-count  → unreadCountSchema
 * POST /api/v1/businesses/{businessId}/notifications/{notificationId}/read → 204
 * POST /api/v1/businesses/{businessId}/notifications/read-all      → 204
 *
 * GET   /api/v1/businesses/{businessId}/notifications/preferences → notificationPreferencesSchema
 * PATCH /api/v1/businesses/{businessId}/notifications/preferences updateNotificationPreferencesRequestSchema → the same
 *
 * - Any member, and only their own: notifications belong to one member of one business (user and
 *   business). Another member's notification, or another business, answers 404 NOT_FOUND.
 * - Newest first. `unread=true` lists only unread ones. Pass `nextCursor` back as `cursor`.
 * - Marking read is naturally repeatable (marking a read notification again changes nothing), so it
 *   needs no Idempotency-Key. Poll the unread count (e.g. every 60 s and on focus); there is no push.
 * - `link` is a path inside the web app (always starts with `/b/{businessId}/`), never an external
 *   URL. Nothing can be approved from a notification: the link opens the Approvals inbox.
 * - The linked item may have changed since (an approval already decided): the page shows its
 *   current state.
 *
 * Errors: 400 VALIDATION_ERROR (bad cursor or filter), 401, 404 NOT_FOUND, 429, 503.
 */
import { z } from 'zod';
import { apiListSchema, paginationQuerySchema } from './api.js';

const isoDate = z.iso.datetime({ offset: false });

/** Types created today. Show unknown types with their title and body: never hide them. */
export const NOTIFICATION_TYPES = [
  /** To Owners and Admins: an action waits in the Approvals inbox. entity approval */
  'approval.requested',
  /** To the member who asked: their request was approved, rejected or expired. entity approval */
  'approval.decided',
  /** To Owners and Admins: this month's AI usage reached 80% of the allowance. */
  'ai.allowance_warning',
  /** To Owners and Admins: the allowance is used up; AI features stop until next month. */
  'ai.allowance_reached',
  /** To Owners and Admins: AI is paused for the moment; our team is on it. */
  'ai.paused',
  /** To Owners: the Meta connection's access ends soon (daily check). entity connected_account */
  'meta.connection_expiring',
  /** To Owners: Meta no longer accepts the connection; reconnect. entity connected_account */
  'meta.connection_needs_reconnect',
  /**
   * Day 15. To Owners: a selected ad account can no longer run ads (sent when that changes, never
   * as a daily repeat). entity connected_asset
   */
  'meta.ad_account_cannot_run',
  /**
   * Day 15. To Owners: the default ad account or Facebook Page could no longer be used, so it was
   * cleared. entity connected_account
   */
  'meta.default_cleared',
  /**
   * Day 16. To Owners and Admins: a new lead from a Meta instant form or, from Week 7, a website form ("call reminder"). No personal
   * data in the title or body; the link opens the contact. entity contact
   */
  'lead.new',
  /**
   * Week 7. To Owners and Admins, once per lead: it is still New some hours after it came in (default 2). No personal data;
   * the link opens the contact. entity contact
   */
  'lead.call_reminder',
  /**
   * Day 19. To the member who submitted a campaign: it stopped (a step failed, no payment method, a check
   * said no, publishing is switched off). entity campaign
   */
  'campaign.needs_attention',
  /** Day 19. To the member who submitted a campaign: it is switched on. entity campaign */
  'campaign.live',
  // Day 20 (D30).
  /** To Owners, Admins and whoever asked: a pause did not reach Facebook; pause it in Ads Manager. entity campaign */
  'campaign.pause_failed',
  /** To whoever asked: a resume or budget change did not go through. entity campaign */
  'campaign.change_failed',
  /** To Owners and Admins: Facebook rejected the ad. entity campaign */
  'campaign.ad_rejected',
  /** To Owners and Admins: 90 % of a total budget is spent. entity campaign */
  'campaign.budget_nearly_spent',
  /** To Owners: the ad account spent 80 % or 90 % of its monthly limit; once per level and month. */
  'ads.monthly_limit_near',
  /** To Owners: the limit is reached; its running campaigns are paused. */
  'ads.monthly_limit_reached',
  // Week 6 (D41). The gateway sends the first three itself, in place of approval.requested and approval.decided.
  /** To Owners and Admins: a broadcast waits in the Approvals inbox. entity approval */
  'broadcast.waiting',
  /** To the member who asked: their broadcast was approved. entity approval */
  'broadcast.approved',
  /** To the member who asked: their monthly plan was approved. entity approval */
  'plan.approved',
  /** The module sends these. entity: its broadcast or post */
  'broadcast.failed',
  'post.published',
  'post.failed',
] as const;

export const notificationEntitySchema = z.strictObject({
  /** e.g. approval */
  type: z.string(),
  id: z.string(),
});

export const notificationSchema = z.strictObject({
  id: z.uuid(),
  type: z.string(),
  title: z.string(),
  body: z.string(),
  /** In-app path, e.g. `/b/{businessId}/approvals?approvalId={id}`; null when there is none. */
  link: z.string().nullable(),
  entity: notificationEntitySchema.nullable(),
  /** Null while unread. */
  readAt: isoDate.nullable(),
  createdAt: isoDate,
});
export type Notification = z.infer<typeof notificationSchema>;
export const notificationListSchema = apiListSchema(notificationSchema);
export type NotificationList = z.infer<typeof notificationListSchema>;

export const listNotificationsQuerySchema = paginationQuerySchema.extend({
  cursor: z.uuid().optional(),
  /** `true`: only unread. */
  unread: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});
export type ListNotificationsQuery = z.input<typeof listNotificationsQuerySchema>;

export const unreadCountSchema = z.strictObject({ count: z.int().min(0) });
export type UnreadCount = z.infer<typeof unreadCountSchema>;

// ---- Emails (Week 6, D41) --------------------------------------------------------------------------

/**
 * Which emails the signed-in member gets from this business. Emails only link into the app; nothing is approved or changed
 * by email. The email about a changed connected account always goes to every Owner and is not here.
 */
export const notificationPreferencesSchema = z.strictObject({
  email: z.strictObject({
    /** "N items need your approval". Default on. Only Owners and Admins get it. */
    approvalsPending: z.boolean(),
    /** Something could not be sent or published. Default off. */
    failures: z.boolean(),
  }),
});
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

/** Send only what changes. */
export const updateNotificationPreferencesRequestSchema = z.strictObject({
  email: notificationPreferencesSchema.shape.email
    .partial()
    .refine((email) => Object.values(email).some((value) => value !== undefined), {
      error: 'Send at least one choice',
    }),
});
export type UpdateNotificationPreferencesRequest = z.infer<
  typeof updateNotificationPreferencesRequestSchema
>;
