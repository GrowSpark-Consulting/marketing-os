/**
 * @marketing-os/gateway (Week 1 plan day 6; DEV-A plan section 0 item 5): the shared activity,
 * approval and notification services and the action gateway that every important action takes from
 * Week 2: checked, approved when needed (V1 plan 9.7), queued and logged.
 */
export {
  createActionRegistry,
  DEFAULT_APPROVAL_EXPIRY_HOURS,
  defineAction,
  type ActionDefinition,
  type ActionJobBase,
  type ActionLimits,
  type ActionRegistry,
  type ActionSpec,
  type ApprovalDescription,
  type Money,
  type RecipientSnapshotSpec,
  type RecipientSpec,
} from './actions.js';
export {
  createApprovals,
  type Approvals,
  type ApprovalsOptions,
  type ListApprovalsInput,
} from './approvals.js';
export type { PlanCoverage, PlanCoverageOptions, PlanItem, PlanRef } from './approved-plans.js';
export {
  moduleActionJobs,
  moduleActions,
  type ActionFacts,
  type ActionModule,
  type ActionModules,
  type BroadcastFacts,
} from './module-actions.js';
export { notifyFailure } from './notify-failure.js';
export { getAiPause, setAiPause, type AiPauseDependencies } from './ai-pause.js';
export {
  getNotificationPreferences,
  updateNotificationPreferences,
} from './notification-preferences.js';
export { getAutonomy, updateAutonomy } from './autonomy.js';
export { readLeadResponseSettings, updateLeadResponseSettings } from './lead-response-settings.js';
export { listPolicies, policyOf, type PolicySource } from './policy-table.js';
export { contactEraseAction, contactEraseJob } from './contact-erase.js';
export { contacts } from './contacts-service.js';
export { type WebsiteFormOptions, type WebsiteFormResult } from './website-leads.js';
export {
  createLeadReplies,
  leadReplyTimes,
  type LeadReplies,
  type LeadRepliesOptions,
  type LeadReplyRequest,
  type LeadReplyResult,
  type LeadReplySender,
  type LeadReplyTimes,
} from './lead-reply.js';
export {
  leadAlertConsumer,
  leadAlertKey,
  leadFollowUpHandler,
  leadFollowUpJob,
} from './lead-alerts.js';
export {
  createMetricsRollups,
  METRICS_NIGHTLY_DAYS,
  metricsNightlyJob,
  reportModuleMetrics,
  type MetricsRollups,
} from './metrics-rollups.js';
export { type ChannelContactOptions, type ChannelContactResult } from './channel-contacts.js';
export {
  domainGoLiveJob,
  sitePublishJob,
  websiteActions,
  type DomainGoLiveFacts,
  type LiveDomain,
  type SitePage,
  type SitePublishFacts,
  type WebsiteAction,
  type WebsiteModule,
} from './website-actions.js';
export {
  contactConsent as consent,
  EXCLUSION_REASONS,
  exclusionCounts,
  type ConsentFilter,
  type Eligibility,
  type ExclusionReason,
} from './consent.js';
export { aiEventRecorder, vaultChangeRecorder, type VaultChange } from './events.js';
export {
  createGateway,
  type AuthorizeOptions,
  type AuthorizeResult,
  type ExecuteRequest,
  type ExecuteResult,
  type Gateway,
  type GatewayOptions,
  type RecipientCounts,
} from './gateway.js';
export {
  approvalExpireHandler,
  approvalExpireJob,
  expireApproval,
  type ExpireOutcome,
} from './jobs/approval-expire.js';
export {
  EMAIL_ALERTS,
  EMAIL_ALERTS_SETTING,
  emailAlertHandler,
  emailAlertJob,
  type EmailAlert,
  type EmailAlertDependencies,
  type EmailAlertResult,
} from './jobs/email-alert.js';
export { testBroadcastHandler, testBroadcastJob } from './jobs/test-broadcast.js';
export { testContactMessageHandler, testContactMessageJob } from './jobs/test-contact-message.js';
export {
  APPROVER_ROLES,
  createNotifications,
  notifyRoles,
  notifyUsers,
  type NewNotification,
  type NotificationsService,
  type NotificationView,
} from './notifications.js';
export { readMonthlyLimit, type AdAction, type StoredSpendLimit } from './ad-guardrails.js';
export {
  mostSpentInAMonth,
  monthlyExcess,
  type ActualSpend,
  type PlannedBudget,
} from './ad-spend.js';
export { type Refusal } from './refusal.js';
export {
  AD_ASSIST_APPROVAL_SETTING,
  AD_BUDGET_CHANGE_SETTING,
  APPROVAL_EXPIRY_SETTING,
  APPROVAL_LIMITS_SETTING,
  AUTOPILOT_LIMITS_SETTING,
  autopilotLimitsSchema,
  MATERIAL_CHANGES_SETTING,
  MONTHLY_LIMIT_ALERTS_SETTING,
  FATIGUE_WARNING_SETTING,
  NO_LEADS_ALERT_SETTING,
  monthlySpendLimitSetting,
  type AutopilotLimits,
} from './settings.js';
export {
  segments,
  type BatchOptions,
  type RecipientBatch,
  type ResolveOptions,
  type SegmentSnapshot,
} from './segments/audience.js';
export {
  createSegments,
  SEGMENT_COUNT_CACHE_MS,
  type SegmentRow,
  type Segments,
} from './segments/service.js';
export { createSegmentSuggest } from './segments/suggest.js';
export { asSystem, asSystemIn } from './system-context.js';
export {
  AI_TEST_TASK,
  defaultActionRegistry,
  testAiGenerationAction,
  testBroadcastAction,
  testContactMessageAction,
} from './test-actions.js';
export {
  CONNECT_STATE_TTL_MS,
  createMetaConnections,
  EXPIRING_WINDOW_MS,
  sha256Hex,
  type MetaConnections,
  type MetaConnectionsOptions,
} from './meta/connections.js';
export {
  metaAdImagesSendHandler,
  metaAdVideoHandler,
  metaCampaignChangeHandler,
  metaCampaignPauseHandler,
  metaCampaignSyncHandlers,
  metaCampaignDeleteHandler,
  metaCampaignPublishHandler,
  metaCampaignStartHandler,
  metaAssetsSyncHandler,
  metaDataDeletionHandler,
  metaTokenHealthHandler,
  type MetaDataDeletionHandlerDependencies,
} from './meta/handlers.js';
export {
  AD_IMAGE_CLAIM_MS,
  createAdImages,
  type AdImages,
  type AdImagesOptions,
  type AdImagesSent,
} from './meta/ad-images.js';
export {
  AD_VIDEO_CLAIM_MS,
  AD_VIDEO_GIVE_UP_MS,
  createAdVideos,
  PIECE_BYTES,
  type AdVideos,
  type AdVideosOptions,
} from './meta/ad-videos.js';
export { createCampaignAi, type CampaignAi, type CampaignAiOptions } from './meta/campaign-ai.js';
export {
  metaAdImagesSendJob,
  metaAdVideoJob,
  metaCampaignChangeJob,
  metaCampaignPauseJob,
  metaCampaignStatusSyncJob,
  metaInsightsResyncJob,
  metaInsightsSyncJob,
  metaCampaignDeleteJob,
  metaCampaignPublishJob,
  metaCampaignStartJob,
  metaAssetsSyncJob,
  metaDataDeletionJob,
  metaLeadProcessJob,
  metaLeadsCleanupJob,
  metaLeadsSafetyNetJob,
  metaTokenHealthJob,
} from './meta/jobs.js';
export { scheduleTokenHealth, TOKEN_HEALTH_INTERVAL_MS } from './meta/token-health.js';
export {
  createCampaignDrafts,
  MINIMUM_BUDGET_KEPT_MS,
  MINIMUM_BUDGET_RETRY_MS,
  TARGETING_CACHE_MS,
  type CampaignDraftListQuery,
  type CampaignDrafts,
  type CampaignDraftsOptions,
  type CampaignStepSave,
} from './meta/campaign-drafts.js';
export { campaignActions, type CampaignActionsOptions } from './meta/campaign-actions.js';
export { campaignChangeActions } from './meta/campaign-changes.js';
export {
  createCampaignControl,
  type CampaignControl,
  type CampaignControlOptions,
} from './meta/campaign-control.js';
export {
  createCampaignSync,
  INSIGHTS_DAYS,
  type CampaignSync,
  type CampaignSyncOptions,
} from './meta/campaign-sync.js';
export {
  ensureCampaignSync,
  INSIGHTS_SYNC_MS,
  STATUS_SYNC_MS,
} from './meta/campaign-sync-tasks.js';
export {
  createCampaignPublisher,
  type CampaignPublisher,
  type CampaignPublisherOptions,
  type CampaignRun,
  type CampaignRunResult,
} from './meta/campaign-publish.js';
export { CAMPAIGN_STUCK_MS } from './meta/campaign-store.js';
export {
  createCampaigns,
  type CampaignListQuery,
  type Campaigns,
  type CampaignsOptions,
} from './meta/campaigns.js';
export {
  createPublishSwitch,
  META_PUBLISH_FLAG,
  type PublishSwitch,
} from './meta/publish-switch.js';
export { readMetaDashboard } from './meta/meta-dashboard.js';
export { createDashboardExplain } from './dashboard-explain.js';
export { readMainDashboard } from './main-dashboard.js';
export { readSmartSteps, SMART_STEPS_SETTING } from './smart-steps.js';
export { createMetaExplain } from './meta/meta-explain.js';
export { CAMPAIGN_GOAL_FLAGS } from './meta/campaign-goals.js';
export { getAdSpendLimit, setAdSpendLimit } from './meta/spend-limits.js';
export {
  createLeadForms,
  type LeadFormListQuery,
  type LeadForms,
  type LeadFormsOptions,
  type LeadPageClaims,
} from './meta/lead-forms.js';
export {
  consentsOf,
  createMetaLeads,
  readAnswers,
  SAFETY_NET_MAX_FORMS,
  SAFETY_NET_OVERLAP_MS,
  SAFETY_NET_WINDOW_MS,
  type LeadListQuery,
  type MetaLeads,
  type MetaLeadsOptions,
  type ProcessOutcome,
  type StoreResult,
} from './meta/leads.js';
export {
  metaLeadProcessHandler,
  metaLeadsCleanupHandler,
  metaLeadsSafetyNetHandler,
} from './meta/lead-handlers.js';
export {
  RAW_LEAD_KEPT_MS,
  releaseLeadPagesOnMeta,
  WEBHOOK_EVENTS_KEPT_MS,
} from './meta/lead-support.js';
export { SAFETY_NET_INTERVAL_MS, SAFETY_NET_PATTERN } from './meta/lead-tasks.js';
export { pageLinkedElsewhere } from './meta/errors.js';
export {
  claimPageSchema,
  createForwarderHub,
  createForwarderPageSync,
  createForwarderRelay,
  FORWARDER_PATH,
  FORWARDER_ROUTES,
  forwardedEventSchema,
  forwardedResultSchema,
  LEAD_GIVE_UP_MS,
  nextAttemptMs,
  pageListSchema,
  REMOVAL_GIVE_UP_MS,
  syncResultSchema,
  type ForwardedEvent,
  type ForwarderDeliveries,
  type ForwarderFetch,
  type ForwarderHub,
  type ForwarderTimer,
} from './meta/forwarder.js';
export {
  createScheduledTasks,
  toTaskViews,
  type ListScheduledTasksInput,
  type ScheduledTasks,
  type ScheduledTasksOptions,
  type TaskActionResult,
} from './scheduled-tasks/registry.js';
export {
  restartStoppedAction,
  SCHEDULED_TASK_CHANGE_ACTION,
  scheduledTaskChangeAction,
  scheduledTaskChangeHandler,
  scheduledTaskChangeJob,
} from './scheduled-tasks/change.js';
// Week 5 (D36): deleting a business.
export {
  BUSINESS_CANCEL_DELETION_ACTION,
  BUSINESS_DELETE_ACTION,
  businessDeletionActions,
  deletionGraceDays,
  readBusinessDeletion,
} from './business-deletion/actions.js';
export {
  businessDeletionEmailHandler,
  deletedEmail,
  ownerEmails,
} from './business-deletion/email.js';
export {
  checkedErasers,
  type BusinessEraser,
  type StopRequest,
} from './business-deletion/eraser.js';
export {
  businessDeletionEmailJob,
  businessDeletionStopJob,
  businessEraseJob,
} from './business-deletion/jobs.js';
export { metaBusinessEraser } from './meta/business-eraser.js';
// Week 6 (D38): web addresses, and what happens the moment a business is locked or kept.
export type { BusinessLockHook } from './business-deletion/lock-hooks.js';
export {
  claimDomain,
  markDomainLive,
  releaseDomain,
  type ClaimedDomain,
  type LockedDomain,
} from './domains/claims.js';
