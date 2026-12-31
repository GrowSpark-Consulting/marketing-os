/**
 * The activity log (Week 1 plan day 6; CLAUDE.md rule 18; V1 plan 9.6, 9.7). Requested by Developer B
 * for the activity page (apps/web/docs/contract-requests/approvals-notifications-activity.md, §3).
 *
 * GET /api/v1/businesses/{businessId}/activity  ?cursor&limit&module&actorType&action&entityType&entityId&from&to
 *     → activityListSchema (any member: Owner, Admin, Editor, Viewer)
 *
 * - Newest first. Cursor pagination: pass `nextCursor` back as `cursor`; null means the last page.
 *   Filters combine with AND and may change between pages only by starting again without a cursor.
 * - `from` (inclusive) and `to` (exclusive) are ISO 8601 instants in UTC. To show "today" or a date
 *   range in the business's timezone, convert the local midnights to UTC first (Intl or a date
 *   library with the business `timezone` from GET /businesses/{id}); `createdAt` is UTC too.
 * - `module` (week 6): one part of the app. It also finds the approvals and refusals of that part.
 * - The log is append-only: entries never change and are never deleted by the app.
 *
 * Errors: 400 VALIDATION_ERROR (bad filter or cursor, `from` not before `to`), 401, 404 NOT_FOUND
 * for a business the caller does not belong to (never 403), 503 SERVICE_UNAVAILABLE.
 */
import { z } from 'zod';
import { apiListSchema, paginationQuerySchema } from './api.js';
import { actorTypeSchema } from './context.js';

const isoDate = z.iso.datetime({ offset: false });

/** Dotted, lower case, e.g. `member.role_changed`. */
export const activityActionSchema = z
  .string()
  .max(100)
  .regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/);

/**
 * Actions written today (more are added by later modules; show unknown actions with a generic
 * sentence, never hide them). `metadata` per action is listed next to each one.
 */
export const ACTIVITY_ACTIONS = [
  /** metadata { name, ownerMembershipId } */
  'business.created',
  /** metadata { changes: { <field>: { from, to } } }: name, timezone, currency, locale */
  'business.updated',
  /** System (staging cleanup, day 7): soft-deleted. metadata { source } */
  'business.deleted',
  /** An Owner asked to delete the business (week 5, D36). metadata { dueAt } */
  'business.deletion_scheduled',
  /** An Owner changed their mind. metadata {} */
  'business.deletion_cancelled',
  /** System: connections cut, tokens destroyed. metadata { stillRunning }: campaigns it could not pause */
  'business.deletion_stopped',
  /** entity invitation; metadata { email, role } */
  'member.invited',
  /** System (staging seed, day 7). entity membership; metadata { userId, role, source } */
  'member.added',
  /** entity membership; metadata { userId, from, to } */
  'member.role_changed',
  /** entity membership; metadata { userId, role } */
  'member.removed',
  /** entity invitation; metadata { membershipId, role, rejoined } */
  'invitation.accepted',
  /** entity invitation; metadata { email, role } */
  'invitation.revoked',
  /** entity secret; metadata { kind, provider, externalRef, status }. Never a value. */
  'secret.created',
  'secret.replaced',
  'secret.revoked',
  'secret.status_changed',
  /** System. metadata { level: 'warning' | 'reached', creditsUsed, allowanceCredits, periodStart } */
  'ai.allowance_warning',
  'ai.allowance_reached',
  /** System. metadata { since } (AI is paused for the whole deployment; our team is alerted) */
  'ai.paused',
  'ai.resumed',
  /** entity approval; metadata { actionType, expiresAt }; AI requests carry `reason` */
  'approval.requested',
  /** entity approval; metadata { actionType, note?, jobId? } */
  'approval.approved',
  'approval.rejected',
  'approval.cancelled',
  /** System. entity approval; metadata { actionType } */
  'approval.expired',
  /** entity job; metadata { actionType, approvalId?, selfApproved?, confirmed?, summaryVersion? (day 29) } */
  'action.queued',
  /** metadata { actionType, reason } (refused by the gateway: permission, consent, …) */
  'action.refused',
  /** System, the fake broadcast's job ran. entity job; metadata { approvalId?, recipients } */
  'test.broadcast.sent',
  /** Business Brain (day 8). entity brain; metadata { fields: [fieldKey…], cleared: [fieldKey…] } */
  'brain.updated',
  /**
   * entity brain_draft (metadata { field }) or brain_service | brain_offer | brain_audience
   * (metadata { kind })
   */
  'brain.draft_accepted',
  'brain.draft_rejected',
  /** entity brain_service | brain_offer | brain_audience; metadata { kind } (+ wasDraft on update) */
  'brain.item_created',
  'brain.item_updated',
  'brain.item_deleted',
  'brain.item_restored',
  /** AI (Write with AI, day 9). entity brain_draft; metadata { field } */
  'brain.draft_written',
  /** AI or system (day 9). entity brain_website_scan; metadata { foundCount } or { reason } */
  'brain.scan_completed',
  'brain.scan_failed',
  /** entity brain_brochure; metadata { contentType, sizeBytes } (never the file name) */
  'brain.brochure_added',
  /** AI or system. entity brain_brochure; metadata { foundCount } or { reason } */
  'brain.brochure_ready',
  'brain.brochure_failed',
  /** entity brain_brochure; metadata { status } */
  'brain.brochure_deleted',
  /** entity brain_website_scan | brain_brochure; metadata { savedFields, savedItems } */
  'brain.found_items_confirmed',
  // Contacts (day 11; D19). The log never holds a contact's personal data (name, phone, email,
  // note or consent wording): only IDs and field names. The values are on the contact's timeline.
  /** entity contact; metadata { source } */
  'contact.created',
  /** System or member (Week 5). entity contact; metadata { channel, source, contactOutcome, touchId } */
  'contact.channel_received',
  // Segments (Week 5; D35): the segment's name, IDs and counts, never its rules.
  /** entity contact_segment; metadata { name } */
  'segment.created',
  /** entity contact_segment; metadata { name, nameChanged, rulesChanged } */
  'segment.updated',
  /** entity contact_segment; metadata { name } */
  'segment.deleted',
  /** entity contact_segment; metadata { snapshotId, channel, recipients, excluded } */
  'segment.snapshot_created',
  /** entity contact; metadata { fields: [name…, custom field ID…], tagsChanged } */
  'contact.updated',
  /** entity contact; metadata {} */
  'contact.deleted',
  'contact.restored',
  /** entity contact; metadata { from, to } */
  'contact.lead_status_changed',
  /** entity contact; metadata {} */
  'contact.note_added',
  /** entity contact; metadata { channel, status, source } */
  'contact.consent_recorded',
  /** Owner. entity contact; metadata { jobId } */
  'contact.erase_requested',
  /** System (the erase job). entity contact; metadata: counts of what was removed */
  'contact.erased',
  /** A file about one person was made (week 5, D37). entity contact; metadata {} */
  'contact.data_exported',
  'contact.consent_exported',
  /** System (Week 7). entity contact; metadata { leadId, channel, firstAttemptMs } */
  'contact.lead_reply_sent',
  /** System. entity contact; metadata { leadId, reasons: { whatsapp?, email? } } (LEAD_REPLY_SKIP_REASONS) */
  'contact.lead_reply_skipped',
  /**
   * An Owner or Admin changed the lead response settings (Week 8). entity business; metadata
   * { changes: { replyAgainAfterHours | remindAfterHours | quietHours: { from, to } } }
   */
  'contacts.lead_response_changed',
  /** entity contact_duplicate; metadata { contactIds, matchedOn } */
  'contact.duplicate_dismissed',
  /** entity contact_tag; metadata { from, to } (tag names) */
  'contact.tag_renamed',
  /** entity contact_tag; metadata { name, contacts } */
  'contact.tag_deleted',
  /** entity contact_custom_field; metadata { label, type } or { changes: [label | position | choices] } */
  'contact.field_created',
  'contact.field_updated',
  'contact.field_archived',
  // Import and export (day 12; D24): IDs and counts only, never the file name or personal data.
  /** entity contact_import; metadata { contentType, sizeBytes } */
  'contacts.import_created',
  /** entity contact_import; metadata { totalRows, matchRule, mappedFields: [field…], consent: { whatsapp, email } (bases) } */
  'contacts.import_started',
  /** System. entity contact_import; metadata { totalRows, created, updated, skipped, duplicates, failed, notes } */
  'contacts.import_completed',
  /** System. entity contact_import; metadata { reason } */
  'contacts.import_failed',
  /** entity contact_import; metadata { status } (the status it was cancelled from) or the counts so far */
  'contacts.import_cancelled',
  /** entity contact_export; metadata { filters } (filter names and IDs, never the search text) */
  'contacts.export_requested',
  /** System. entity contact_export; metadata { rowCount } or { reason } */
  'contacts.export_completed',
  'contacts.export_failed',
  /** entity contact_export | contact_import; metadata { file: export | error_report } */
  'contacts.file_link_created',
  // ---- Meta connection (day 13, D23). entity connected_account. Never a token or Meta user ID.
  /** metadata { status, missingPermissions } */
  'meta.connected',
  'meta.reconnected',
  /** User (the Owner) or system (Meta's callbacks); metadata { reason, assetsRemoved } */
  'meta.disconnected',
  /** metadata { assetIds } (the full new selection) */
  'meta.assets_selected',
  /** metadata { adAccountId, pageId, from } or, by the system, { cleared, cause } */
  'meta.defaults_changed',
  /** System (daily check or a failed call). metadata { status, reason, from } or { reason } */
  'meta.needs_reconnect',
  /** System (daily check): the status changed otherwise (e.g. to expiring). metadata { status, reason, from } */
  'meta.token_checked',
  /** System (Meta's deauthorise or data-deletion callback). entity meta_data_deletion; metadata { kind } */
  'meta.data_deletion_completed',
  /**
   * Day 15, system (Refresh or the daily check): an ad account's "can run ads" changed. entity
   * connected_asset; metadata { externalId, canRunAds, cannotRunReason, from: { canRunAds,
   * cannotRunReason } }
   */
  'meta.ad_account_status_changed',
  // ---- Lead forms and leads (day 16, D23). IDs, statuses and counts only: never answers, names,
  // phones or emails.
  /** entity lead_form; metadata { metaFormId, pageExternalId, questionTypes, consentChannels } */
  'meta.lead_form_created',
  /** entity connected_asset (the Page); metadata { pageExternalId, found, added } */
  'meta.lead_forms_refreshed',
  /** entity connected_asset (the Page); metadata { pageExternalId, status, failure?, cause } */
  'meta.lead_webhook_changed',
  /**
   * System: a Meta lead reached contacts. entity meta_lead; metadata { contactId, contactOutcome,
   * formId, via, consentGiven: { whatsapp, email } }
   */
  'meta.lead_received',
  // ---- Campaign drafts (day 17, D26). entity campaign_draft. IDs, statuses and field names only.
  /** metadata { adAccountExternalId } */
  'campaign_draft.created',
  /** metadata { step, fields, stepStatuses: { campaign, adSet, ad, leadCollection } } */
  'campaign_draft.step_saved',
  /** A person had the AI check the ad's texts (day 18). metadata { flags: how many problems it named } */
  'campaign_draft.policy_checked',
  /** "Check again" on the checklist (day 18). metadata { landingPage: how opening it went, or null } */
  'campaign_draft.checked',
  /** metadata {} */
  'campaign_draft.deleted',
  // ---- Campaigns (day 19, D29). entity campaign. The reason is the requester's, the AI's included.
  /** metadata { draftId, adAccountExternalId, approvalId? } */
  'campaign.submitted',
  /** metadata { draftId, approvalId?, selfApproved, autopilot?, approvedByUserId } */
  'campaign.publish_approved',
  /** The approval was rejected, cancelled or expired. metadata { draftId, approvalId, outcome } */
  'campaign.publish_not_approved',
  /** System: made on Meta, paused. metadata { step, metaObjectId, found: it was there already } */
  'campaign.step_created',
  /** System: metadata { status, step, problem, metaCode?, metaSubcode?, metaTraceId? } */
  'campaign.publish_stopped',
  /** System: complete and paused until its start. metadata { startsAt, scheduledTaskId } */
  'campaign.scheduled',
  /** System: switched on. metadata { approvalId?, approvedByUserId, delivery } */
  'campaign.activated',
  /** metadata { from, step } */
  'campaign.retry_requested',
  /** The payment method was checked again. metadata { found } */
  'campaign.payment_rechecked',
  /** metadata { from } */
  'campaign.delete_requested',
  /** System: gone from Meta before it ever ran. metadata { draftId, deleted: how many objects } */
  'campaign.deleted',
  // Day 20 (D30): after it is switched on. A system pause carries its reason (the monthly limit).
  /** metadata { cause: CAMPAIGN_PAUSE_REASONS, from, approvalId? } */
  'campaign.pause_requested',
  /** metadata { approvalId?, selfApproved? } */
  'campaign.resume_requested',
  /** metadata { from, to, approvalId?, selfApproved? } (money) */
  'campaign.budget_change_requested',
  /** "Pause all campaigns". entity null; metadata { adAccountExternalId or null, campaigns: how many } */
  'campaign.pause_all_requested',
  /** System: done on Meta. metadata { cause } */
  'campaign.paused',
  /** System: metadata { delivery } */
  'campaign.resumed',
  /** System: metadata { from, to } (money) */
  'campaign.budget_changed',
  /** System: Meta or a check said no. metadata { change, problem } */
  'campaign.change_failed',
  /** System: the sync found a change made in Meta Ads Manager. metadata { fields, from, to } */
  'campaign.changed_outside',
  /** System: its end date passed, or it is gone from Meta. metadata { cause: end_date or deleted } */
  'campaign.ended',
  /**
   * System: `pnpm meta:publish` switched a feature of the business on or off (day 19). metadata
   * { flag, enabled }
   */
  'feature_flag.changed',
  // ---- Ad spend guardrails (day 18, D27).
  /**
   * An Owner or Admin set an ad account's monthly spend limit. entity connected_asset; metadata
   * { adAccountExternalId, limit, from } (money, or null)
   */
  'ads.spend_limit_changed',
  /**
   * System (day 18): an image chosen in a campaign draft went to the ad account's image library, or
   * Facebook did not take it. entity media_asset; metadata { adAccountExternalId, draftId }
   */
  'ads.image_uploaded',
  'ads.image_refused',
  /**
   * System (day 22): a video chosen in a campaign draft was sent to the ad account, or cannot be used in an ad.
   * entity media_asset; metadata { adAccountExternalId, sizeBytes? }
   */
  'ads.video_uploaded',
  'ads.video_failed',
  // ---- Scheduled-task registry (day 15, V1 plan 3.7). entity scheduled_task. metadata { kind, from }
  // plus: rescheduled { runAt, previousRunAt, pattern?, approvalId?, selfApproved }; run_now and
  // retried { approvalId?, selfApproved? }.
  'scheduled_task.paused',
  'scheduled_task.resumed',
  'scheduled_task.rescheduled',
  'scheduled_task.cancelled',
  'scheduled_task.run_now',
  'scheduled_task.retried',
  // ---- Web addresses (Week 6, D38). entity domain_claim; metadata { domain, siteId }
  'domain.claimed',
  /** System: visitors see the website on it from now on. */
  'domain.live',
  /** metadata + { cause: 'released' | 'business_deletion' } */
  'domain.released',
  /** An Owner kept the business: it has the address again. metadata + { live } */
  'domain.restored',
  // ---- Approvals and autonomy (Week 6, D39, D40).
  /** entity business; metadata { changes: { <field>: { from, to } } }: autonomyLevel, limits, expiry, material changes */
  'autonomy.changed',
  /** A plan was approved in one go. entity plan (the module's ID); metadata { kind, version, startsOn, endsOn, maxItems, approvalId } */
  'plan.approved',
  /** An Owner paused or resumed all AI of this business. entity business; metadata {} or { since } */
  'ai.paused_by_owner',
  'ai.resumed_by_owner',
] as const;

/**
 * The parts of the app, for the `module` filter. `actions`: how its entries begin; `requests`: how the action types begin
 * whose approvals (`approval.*`, `action.*`) belong to it. Every entry above is in exactly one module.
 */
export const ACTIVITY_MODULE_PREFIXES = {
  business: { actions: ['business.', 'feature_flag.', 'autonomy.'], requests: ['business.'] },
  team: { actions: ['member.', 'invitation.'], requests: [] },
  connections: {
    actions: [
      'secret.',
      'meta.connected',
      'meta.reconnected',
      'meta.disconnected',
      'meta.assets_selected',
      'meta.defaults_changed',
      'meta.needs_reconnect',
      'meta.token_checked',
      'meta.data_deletion_completed',
      'meta.ad_account_status_changed',
    ],
    requests: ['connection.'],
  },
  ai: { actions: ['ai.'], requests: [] },
  approvals: { actions: ['approval.', 'action.', 'plan.'], requests: [] },
  brain: { actions: ['brain.', 'onboarding.'], requests: ['brain.'] },
  contacts: {
    actions: ['contact.', 'contacts.', 'segment.', 'meta.lead'],
    requests: ['contacts.'],
  },
  meta_ads: { actions: ['campaign.', 'campaign_draft.', 'ads.'], requests: ['meta.'] },
  website: { actions: ['site.', 'domain.'], requests: ['site.', 'domain.'] },
  messaging: {
    actions: ['broadcast.', 'whatsapp.', 'email.'],
    requests: ['whatsapp.', 'email.'],
  },
  social: { actions: ['social.', 'post.'], requests: ['social.'] },
  blog: { actions: ['blog.'], requests: ['blog.'] },
  automation: { actions: ['automation.'], requests: ['automation.'] },
  media: { actions: ['media.'], requests: [] },
  scheduled_tasks: { actions: ['scheduled_task.'], requests: ['scheduled_task.'] },
} as const satisfies Record<string, { actions: readonly string[]; requests: readonly string[] }>;
export type ActivityModule = keyof typeof ACTIVITY_MODULE_PREFIXES;
export const ACTIVITY_MODULES = Object.keys(ACTIVITY_MODULE_PREFIXES) as [
  ActivityModule,
  ...ActivityModule[],
];
export const activityModuleSchema = z.enum(ACTIVITY_MODULES);

export const activityEntitySchema = z.strictObject({
  /** e.g. business, membership, invitation, secret, approval, job */
  type: z.string(),
  id: z.string(),
});

export const activityActorSchema = z.strictObject({
  type: actorTypeSchema,
  /**
   * The signed-in user; for the AI or a job, the user it acted for (null when nobody asked, e.g. the
   * system expiring an approval).
   */
  userId: z.uuid().nullable(),
  /** The user's name, else their email; null when there is no user or they are no longer known. */
  name: z.string().nullable(),
});

export const activityEntrySchema = z.strictObject({
  id: z.uuid(),
  actor: activityActorSchema,
  action: activityActionSchema,
  entity: activityEntitySchema.nullable(),
  /** Why: always present for AI actions; optional otherwise. */
  reason: z.string().nullable(),
  /** Small, action-specific facts (see ACTIVITY_ACTIONS). Never secrets, tokens or message text. */
  metadata: z.record(z.string(), z.json()),
  /** The request that wrote it (same as X-Request-Id, logs and Sentry): show on support screens. */
  requestId: z.string(),
  createdAt: isoDate,
});
export type ActivityEntry = z.infer<typeof activityEntrySchema>;
export const activityListSchema = apiListSchema(activityEntrySchema);
export type ActivityList = z.infer<typeof activityListSchema>;

export const listActivityQuerySchema = paginationQuerySchema
  .extend({
    /** The ID of the last entry of the previous page (nextCursor). */
    cursor: z.uuid().optional(),
    module: activityModuleSchema.optional(),
    actorType: actorTypeSchema.optional(),
    /** Exact action, e.g. `member.invited`. */
    action: activityActionSchema.optional(),
    entityType: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .optional(),
    /** Needs entityType. */
    entityId: z.string().min(1).max(200).optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
  })
  .refine((q) => q.entityId === undefined || q.entityType !== undefined, {
    error: 'entityId needs entityType',
    path: ['entityId'],
  })
  .refine(
    (q) => q.from === undefined || q.to === undefined || Date.parse(q.from) < Date.parse(q.to),
    {
      error: '`from` must be before `to`',
      path: ['from'],
    },
  );
export type ListActivityQuery = z.input<typeof listActivityQuerySchema>;
