/**
 * The OpenAPI 3.1 document of the API (Week 1 plan day 7: "Publish the OpenAPI docs"), built from
 * the Zod schemas in packages/contracts and the business route registry. Nothing is written by hand
 * twice: a route's method, path and permission come from BUSINESS_ROUTES, its request and response
 * shapes from the same contract schemas the handlers parse and send with.
 *
 * `BUSINESS_DOCS` is typed `Record<BusinessOperation, …>`, so a new registry route does not compile
 * until it is documented here. The committed copy (docs/api/openapi.json) is checked by a test, so a
 * contract change without `pnpm api:openapi` fails CI.
 *
 * OpenAPI 3.1 uses JSON Schema 2020-12, which is Zod 4's default `toJSONSchema` target.
 */
import {
  publishSiteRequestSchema,
  addDomainRequestSchema,
  domainGoLiveRequestSchema,
  siteDomainListSchema,
  createFormRequestSchema,
  publishedPageLinkListSchema,
  formListSchema,
  formSchema,
  formStartResponseSchema,
  formSubmissionListSchema,
  publicFormSubmitRequestSchema,
  publicFormSubmitResponseSchema,
  updateFormRequestSchema,
  siteDomainSchema,
  updateDomainRequestSchema,
  rollbackSiteRequestSchema,
  siteVersionListSchema,
  generateSiteRequestSchema,
  siteGenerationSchema,
  writeSectionWithAiRequestSchema,
  writeSectionWithAiResponseSchema,
  acceptInvitationRequestSchema,
  acceptInvitationResponseSchema,
  actionResultSchema,
  activityListSchema,
  aiEstimateRequestSchema,
  aiEstimateSchema,
  aiPauseSchema,
  aiReminderListSchema,
  aiTestRequestSchema,
  aiTestResponseSchema,
  aiUsageSchema,
  autonomySchema,
  notificationPreferencesSchema,
  updateAiPauseRequestSchema,
  updateNotificationPreferencesRequestSchema,
  apiErrorSchema,
  approvalListSchema,
  approvalSchema,
  approveRequestSchema,
  businessDeletionSchema,
  businessSchema,
  brainSchema,
  updateBrainRequestSchema,
  brainCompletenessSchema,
  brainDraftDecisionRequestSchema,
  brainDraftDecisionResultSchema,
  brainWriteRequestSchema,
  brainWriteResponseSchema,
  listBrainItemsQuerySchema,
  brainServiceSchema,
  brainServiceListSchema,
  createBrainServiceRequestSchema,
  updateBrainServiceRequestSchema,
  brainOfferSchema,
  brainOfferListSchema,
  createBrainOfferRequestSchema,
  updateBrainOfferRequestSchema,
  brainAudienceSchema,
  brainAudienceListSchema,
  createBrainAudienceRequestSchema,
  updateBrainAudienceRequestSchema,
  addContactNoteRequestSchema,
  consentHistorySchema,
  consentRecordSchema,
  contactListSchema,
  contactSchema,
  contactTagListSchema,
  contactTagSchema,
  contactTimelineEventSchema,
  contactTimelineSchema,
  createContactRequestSchema,
  createCustomFieldRequestSchema,
  customFieldListSchema,
  customFieldSchema,
  duplicateCountSchema,
  duplicateListSchema,
  duplicateSchema,
  eraseContactResponseSchema,
  listConsentsQuerySchema,
  listContactsQuerySchema,
  listContactTagsQuerySchema,
  listDuplicatesQuerySchema,
  listTimelineQuerySchema,
  recordConsentRequestSchema,
  renameTagRequestSchema,
  setLeadStatusRequestSchema,
  updateContactRequestSchema,
  updateCustomFieldRequestSchema,
  createMediaFolderRequestSchema,
  createMediaUploadRequestSchema,
  paginationQuerySchema,
  createMediaUploadResponseSchema,
  mediaAssetSchema,
  mediaFolderSchema,
  mediaFoldersResponseSchema,
  mediaListQuerySchema,
  mediaListResponseSchema,
  mediaTagsResponseSchema,
  updateMediaRequestSchema,
  createBusinessRequestSchema,
  createInvitationRequestSchema,
  executeActionRequestSchema,
  healthResponseSchema,
  IDEMPOTENCY_KEY_HEADER,
  invitationListSchema,
  invitationSchema,
  jobStatusSchema,
  listActivityQuerySchema,
  listApprovalsQuerySchema,
  listInvitationsQuerySchema,
  listMembersQuerySchema,
  listNotificationsQuerySchema,
  memberListSchema,
  memberSchema,
  meResponseSchema,
  notificationListSchema,
  readyResponseSchema,
  rejectRequestSchema,
  REQUEST_ID_HEADER,
  unreadCountSchema,
  updateBusinessRequestSchema,
  updateAutonomyRequestSchema,
  leadResponseSettingsSchema,
  updateLeadResponseSettingsRequestSchema,
  updateMemberRequestSchema,
  brochureSchema,
  confirmFoundItemsRequestSchema,
  dashboardActionsSchema,
  dashboardExplanationSchema,
  dashboardSummarySchema,
  explainDashboardRequestSchema,
  onboardingAnswerRequestSchema,
  onboardingQuestionRequestSchema,
  onboardingStateSchema,
  onboardingSuggestedChoiceSchema,
  onboardingSuggestionsSchema,
  onboardingWriteRequestSchema,
  onboardingWriteResultSchema,
  websiteScanResultSchema,
  websiteScanSchema,
  confirmFoundItemsResultSchema,
  createBrochureRequestSchema,
  createBrochureResponseSchema,
  foundItemsSchema,
  contactImportListSchema,
  consentAuditSchema,
  contactExportListSchema,
  contactExportSchema,
  contactFiltersSchema,
  listContactExportsQuerySchema,
  contactImportSchema,
  createContactImportRequestSchema,
  createContactImportResponseSchema,
  listContactImportsQuerySchema,
  signedDownloadSchema,
  startContactImportRequestSchema,
  completeMetaConnectionRequestSchema,
  connectedAssetsSchema,
  metaConnectionSchema,
  metaDefaultsSchema,
  refreshConnectedAssetsResponseSchema,
  startMetaConnectionRequestSchema,
  startMetaConnectionResponseSchema,
  updateAssetSelectionRequestSchema,
  updateMetaDefaultsRequestSchema,
  adSpendLimitSchema,
  updateAdSpendLimitRequestSchema,
  listScheduledTasksQuerySchema,
  connectedAssetSchema,
  audienceEstimateSchema,
  adCopySchema,
  adPolicyCheckSchema,
  audienceSuggestionsSchema,
  campaignDraftListSchema,
  campaignDraftSchema,
  campaignListSchema,
  campaignSchema,
  createCampaignDraftRequestSchema,
  interestSearchResultSchema,
  listCampaignDraftsQuerySchema,
  getCampaignQuerySchema,
  listCampaignsQuerySchema,
  pauseAllCampaignsRequestSchema,
  pauseAllCampaignsResponseSchema,
  updateCampaignBudgetRequestSchema,
  submitCampaignDraftServerSchema,
  locationSearchResultSchema,
  saveAdSetStepRequestSchema,
  saveAdStepRequestSchema,
  saveCampaignStepRequestSchema,
  saveLeadCollectionStepRequestSchema,
  adVideoThumbnailListSchema,
  savedAudienceListSchema,
  searchInterestsQuerySchema,
  searchLocationsQuerySchema,
  explainMetaMetricRequestSchema,
  mainDashboardQuerySchema,
  mainDashboardSchema,
  metaDashboardQuerySchema,
  metaDashboardSchema,
  metaMetricExplanationSchema,
  writeAdCopyRequestSchema,
  createLeadFormRequestSchema,
  leadFormListSchema,
  leadFormSchema,
  leadListSchema,
  leadSchema,
  listLeadFormsQuerySchema,
  listLeadsQuerySchema,
  refreshLeadFormsRequestSchema,
  rescheduleTaskRequestSchema,
  scheduledTaskListSchema,
  scheduledTaskSchema,
  createSegmentRequestSchema,
  listSegmentContactsQuerySchema,
  listSegmentsQuerySchema,
  previewSegmentRequestSchema,
  segmentCountQuerySchema,
  segmentCountSchema,
  segmentListSchema,
  segmentPreviewSchema,
  segmentSchema,
  updateSegmentRequestSchema,
  addSectionRequestSchema,
  createPageRequestSchema,
  createSectionTemplateRequestSchema,
  createSiteRequestSchema,
  duplicatePageRequestSchema,
  duplicateSectionRequestSchema,
  sitePageListSchema,
  pageSchema,
  reorderSectionsRequestSchema,
  sectionTemplateListQuerySchema,
  sectionTemplateListSchema,
  sectionTemplateSchema,
  siteListSchema,
  siteSchema,
  updateNavigationRequestSchema,
  updatePageRequestSchema,
  updateSectionRequestSchema,
  updateSiteRequestSchema,
} from '@marketing-os/contracts';
import {
  claimPageSchema,
  forwardedEventSchema,
  forwardedResultSchema,
  pageListSchema,
  syncResultSchema,
} from '@marketing-os/gateway';
import { z } from 'zod';
import {
  BUSINESS_ROUTES,
  type BusinessOperation,
  type BusinessRouteSpec,
} from '../routes/business-routes.js';

interface OperationDoc {
  summary: string;
  /** Request body schema (JSON). */
  body?: z.ZodType;
  /** Query string schema (an object schema). */
  query?: z.ZodObject;
  /** Success status and body schema; no schema = empty body (204). */
  status: 200 | 201 | 202 | 204;
  response?: z.ZodType;
  /**
   * Day 15: also answers 202 with the same body when the change waits in the Approvals inbox
   * (scheduled-task registry: the unchanged task with `pendingChange`).
   */
  pendingApproval?: true;
}

const BUSINESS_DOCS: Record<BusinessOperation, OperationDoc> = {
  getBusiness: { summary: 'The business, with my role', status: 200, response: businessSchema },
  getBusinessDeletion: {
    summary: 'Whether the business is being deleted, and when; also answers while it is locked',
    status: 200,
    response: businessDeletionSchema,
  },
  scheduleBusinessDeletion: {
    summary:
      'Delete the business: locks it now, deletes everything after the grace period (Owner, recent sign-in). 409 deletion_already_scheduled',
    status: 202,
    response: businessDeletionSchema,
  },
  cancelBusinessDeletion: {
    summary:
      'Keep the business (Owner, recent sign-in). 409 deletion_not_scheduled, deletion_started',
    status: 200,
    response: businessDeletionSchema,
  },
  updateBusiness: {
    summary: 'Update name, timezone, currency or locale',
    body: updateBusinessRequestSchema,
    status: 200,
    response: businessSchema,
  },
  listMembers: {
    summary: 'Members (cursor pagination)',
    query: listMembersQuerySchema,
    status: 200,
    response: memberListSchema,
  },
  updateMember: {
    summary: "Change a member's role (Owner changes need a recent sign-in)",
    body: updateMemberRequestSchema,
    status: 200,
    response: memberSchema,
  },
  removeMember: {
    summary: 'Remove a member (soft removal; removing an Owner needs a recent sign-in)',
    status: 204,
  },
  createInvitation: {
    summary: 'Invite by email (rate-limited; inviting an Owner needs a recent sign-in)',
    body: createInvitationRequestSchema,
    status: 201,
    response: invitationSchema,
  },
  listInvitations: {
    summary: 'Invitations (cursor pagination, optional status filter)',
    query: listInvitationsQuerySchema,
    status: 200,
    response: invitationListSchema,
  },
  revokeInvitation: { summary: 'Cancel an invitation (idempotent)', status: 204 },
  getAutonomy: {
    summary: 'The autonomy level, the approval limits of this business, and what needs an approval',
    status: 200,
    response: autonomySchema,
  },
  updateAutonomy: {
    summary:
      'Change the autonomy level or limits (Owner, Admin): send only what changes, null turns a limit off',
    body: updateAutonomyRequestSchema,
    status: 200,
    response: autonomySchema,
  },
  getLeadResponseSettings: {
    summary: 'How a new lead is answered and when the team is reminded',
    status: 200,
    response: leadResponseSettingsSchema,
  },
  updateLeadResponseSettings: {
    summary: 'Change the instant reply limit, the reminder or the quiet hours (Owner, Admin)',
    body: updateLeadResponseSettingsRequestSchema,
    status: 200,
    response: leadResponseSettingsSchema,
  },
  getAiUsage: { summary: 'AI credits used this month', status: 200, response: aiUsageSchema },
  getAiPause: {
    summary: 'Whether AI stands still: by an Owner of this business, or for everybody',
    status: 200,
    response: aiPauseSchema,
  },
  updateAiPause: {
    summary: 'Pause or resume all AI of this business (Owner)',
    body: updateAiPauseRequestSchema,
    status: 200,
    response: aiPauseSchema,
  },
  getNotificationPreferences: {
    summary: 'Which emails I get from this business',
    status: 200,
    response: notificationPreferencesSchema,
  },
  updateNotificationPreferences: {
    summary: 'Choose which emails I get: send only what changes',
    body: updateNotificationPreferencesRequestSchema,
    status: 200,
    response: notificationPreferencesSchema,
  },
  estimateAi: {
    summary: 'Estimate the credits of an AI task',
    body: aiEstimateRequestSchema,
    status: 200,
    response: aiEstimateSchema,
  },
  listAiReminders: {
    summary: 'Heavy-task notices I muted',
    status: 200,
    response: aiReminderListSchema,
  },
  muteAiReminder: { summary: '"Don\'t remind me" for one AI task', status: 204 },
  unmuteAiReminder: { summary: 'Show the heavy-task notice again', status: 204 },
  testAi: {
    summary: 'Queue a test AI call (through the action gateway); returns the job ID',
    body: aiTestRequestSchema,
    status: 202,
    response: aiTestResponseSchema,
  },
  getJob: {
    summary: 'State of a background job of this business',
    status: 200,
    response: jobStatusSchema,
  },
  listActivity: {
    summary: 'Activity log (cursor pagination, filters)',
    query: listActivityQuerySchema,
    status: 200,
    response: activityListSchema,
  },
  executeAction: {
    summary: 'Run an action through the gateway: queued, or waiting for approval',
    body: executeActionRequestSchema,
    status: 202,
    response: actionResultSchema,
  },
  listApprovals: {
    summary: 'Approvals inbox (pending first, cursor pagination)',
    query: listApprovalsQuerySchema,
    status: 200,
    response: approvalListSchema,
  },
  getApproval: { summary: 'One approval', status: 200, response: approvalSchema },
  approveApproval: {
    summary: 'Approve (Owner, Admin); the action is queued exactly once',
    body: approveRequestSchema,
    status: 200,
    response: approvalSchema,
  },
  rejectApproval: {
    summary: 'Reject with a note (Owner, Admin)',
    body: rejectRequestSchema,
    status: 200,
    response: approvalSchema,
  },
  cancelApproval: {
    summary: 'Cancel (the requester, an Owner or an Admin)',
    status: 200,
    response: approvalSchema,
  },
  listNotifications: {
    summary: 'My notifications (cursor pagination)',
    query: listNotificationsQuerySchema,
    status: 200,
    response: notificationListSchema,
  },
  getUnreadNotificationCount: {
    summary: 'My unread notification count',
    status: 200,
    response: unreadCountSchema,
  },
  markAllNotificationsRead: { summary: 'Mark all my notifications read', status: 204 },
  markNotificationRead: { summary: 'Mark one notification read', status: 204 },
  getBrain: { summary: 'The Business Brain', status: 200, response: brainSchema },
  updateBrain: {
    summary: 'Change Brain fields by hand',
    body: updateBrainRequestSchema,
    status: 200,
    response: brainSchema,
  },
  getBrainCompleteness: {
    summary: 'How complete the Brain is',
    status: 200,
    response: brainCompletenessSchema,
  },
  acceptBrainDrafts: {
    summary: 'Accept Brain drafts',
    body: brainDraftDecisionRequestSchema,
    status: 200,
    response: brainDraftDecisionResultSchema,
  },
  rejectBrainDrafts: {
    summary: 'Reject Brain drafts',
    body: brainDraftDecisionRequestSchema,
    status: 200,
    response: brainDraftDecisionResultSchema,
  },
  writeBrainField: {
    summary: 'Write a Brain field with AI (queues a job; the result is a draft)',
    body: brainWriteRequestSchema,
    status: 202,
    response: brainWriteResponseSchema,
  },
  listBrainServices: {
    summary: 'List Brain services',
    query: listBrainItemsQuerySchema,
    status: 200,
    response: brainServiceListSchema,
  },
  createBrainService: {
    summary: 'Add a Brain service',
    body: createBrainServiceRequestSchema,
    status: 201,
    response: brainServiceSchema,
  },
  updateBrainService: {
    summary: 'Change a Brain service',
    body: updateBrainServiceRequestSchema,
    status: 200,
    response: brainServiceSchema,
  },
  deleteBrainService: { summary: 'Delete a Brain service (restorable for 30 days)', status: 204 },
  restoreBrainService: {
    summary: 'Restore a deleted Brain service',
    status: 200,
    response: brainServiceSchema,
  },
  listBrainOffers: {
    summary: 'List Brain offers',
    query: listBrainItemsQuerySchema,
    status: 200,
    response: brainOfferListSchema,
  },
  createBrainOffer: {
    summary: 'Add a Brain offer',
    body: createBrainOfferRequestSchema,
    status: 201,
    response: brainOfferSchema,
  },
  updateBrainOffer: {
    summary: 'Change a Brain offer',
    body: updateBrainOfferRequestSchema,
    status: 200,
    response: brainOfferSchema,
  },
  deleteBrainOffer: { summary: 'Delete a Brain offer (restorable for 30 days)', status: 204 },
  restoreBrainOffer: {
    summary: 'Restore a deleted Brain offer',
    status: 200,
    response: brainOfferSchema,
  },
  listBrainAudiences: {
    summary: 'List Brain audiences',
    query: listBrainItemsQuerySchema,
    status: 200,
    response: brainAudienceListSchema,
  },
  createBrainAudience: {
    summary: 'Add a Brain audience',
    body: createBrainAudienceRequestSchema,
    status: 201,
    response: brainAudienceSchema,
  },
  updateBrainAudience: {
    summary: 'Change a Brain audience',
    body: updateBrainAudienceRequestSchema,
    status: 200,
    response: brainAudienceSchema,
  },
  deleteBrainAudience: { summary: 'Delete a Brain audience (restorable for 30 days)', status: 204 },
  restoreBrainAudience: {
    summary: 'Restore a deleted Brain audience',
    status: 200,
    response: brainAudienceSchema,
  },
  createBrainBrochure: {
    summary: 'Start a brochure upload (returns a signed upload link)',
    body: createBrochureRequestSchema,
    status: 201,
    response: createBrochureResponseSchema,
  },
  completeBrainBrochure: {
    summary: 'Tell the server the brochure upload finished (queues reading it)',
    status: 202,
    response: brochureSchema,
  },
  getBrainBrochure: { summary: 'A brochure and its state', status: 200, response: brochureSchema },
  getBrainBrochureFoundItems: {
    summary: 'What the brochure found, grouped for the confirm card',
    status: 200,
    response: foundItemsSchema,
  },
  confirmBrainBrochure: {
    summary: 'Save the ticked found items into the Business Brain',
    body: confirmFoundItemsRequestSchema,
    status: 200,
    response: confirmFoundItemsResultSchema,
  },
  deleteBrainBrochure: {
    summary: 'Cancel or remove a brochure (the file is deleted)',
    status: 204,
  },
  getOnboarding: {
    summary: 'The chat onboarding: current question, answers, progress and the website scan',
    status: 200,
    response: onboardingStateSchema,
  },
  answerOnboarding: {
    summary: 'Answer a question (saved in the Business Brain as accepted)',
    body: onboardingAnswerRequestSchema,
    status: 200,
    response: onboardingStateSchema,
  },
  skipOnboarding: {
    summary: 'Skip a question (or its follow-up)',
    body: onboardingQuestionRequestSchema,
    status: 200,
    response: onboardingStateSchema,
  },
  backOnboarding: {
    summary: 'Go back to an earlier question',
    body: onboardingQuestionRequestSchema,
    status: 200,
    response: onboardingStateSchema,
  },
  getOnboardingSuggestions: {
    summary: '3–4 suggestions for a describing question (AI, else the industry starter pack)',
    status: 200,
    response: onboardingSuggestionsSchema,
  },
  getOnboardingSuggestedChoice: {
    summary: 'One suggested choice with a short reason (null: none)',
    status: 200,
    response: onboardingSuggestedChoiceSchema,
  },
  writeOnboardingAnswer: {
    summary: "Write with AI on the user's own draft of a describing answer (saves nothing)",
    body: onboardingWriteRequestSchema,
    status: 200,
    response: onboardingWriteResultSchema,
  },
  finishOnboarding: {
    summary: 'Finish onboarding (the required questions must be answered)',
    status: 200,
    response: onboardingStateSchema,
  },
  getOnboardingScan: {
    summary: 'The latest website scan and, once completed, what it found',
    status: 200,
    response: websiteScanResultSchema,
  },
  confirmOnboardingScan: {
    summary: 'Save the ticked website items into the Business Brain',
    body: confirmFoundItemsRequestSchema,
    status: 200,
    response: confirmFoundItemsResultSchema,
  },
  retryOnboardingScan: {
    summary: 'Scan the website again after a failed scan (at most 3 scans)',
    status: 202,
    response: websiteScanSchema,
  },
  getDashboardSummary: {
    summary: 'The dashboard: this month in numbers and the next steps',
    status: 200,
    response: dashboardSummarySchema,
  },
  getMainDashboard: {
    summary:
      'The main dashboard, from our own daily numbers (never a live call): headline per currency with the period before, the funnel, leads by source and campaign, Meta Ads, and the website, messaging and social blocks. Without days: the last 30. Meaning of each number: docs/metrics.md',
    query: mainDashboardQuerySchema,
    status: 200,
    response: mainDashboardSchema,
  },
  getDashboardActions: {
    summary:
      'What to do today: next steps found by fixed rules (no AI), pending approvals, my unread alerts, the latest activity, AI credits',
    status: 200,
    response: dashboardActionsSchema,
  },
  explainDashboardNumber: {
    summary:
      'AI explains a headline number or a step of the funnel in plain words, with up to 3 suggestions (Owner, Admin, Editor); the same question is free for 24 hours. 409 no_numbers; 503 ai_paused, ai_unavailable, ai_answer_unusable',
    body: explainDashboardRequestSchema,
    status: 200,
    response: dashboardExplanationSchema,
  },
  listContacts: {
    summary: 'List contacts: search, filters, newest first',
    query: listContactsQuerySchema,
    status: 200,
    response: contactListSchema,
  },
  createContact: {
    summary: 'Create a contact (phone or email required)',
    body: createContactRequestSchema,
    status: 201,
    response: contactSchema,
  },
  listSegments: {
    summary: 'List segments, by name',
    query: listSegmentsQuerySchema,
    status: 200,
    response: segmentListSchema,
  },
  createSegment: {
    summary: 'Save a segment',
    body: createSegmentRequestSchema,
    status: 201,
    response: segmentSchema,
  },
  previewSegment: {
    summary: 'Count and first contacts of rules that are not saved',
    body: previewSegmentRequestSchema,
    status: 200,
    response: segmentPreviewSchema,
  },
  getSegment: { summary: 'Get a segment', status: 200, response: segmentSchema },
  updateSegment: {
    summary: 'Rename a segment or replace its rules',
    body: updateSegmentRequestSchema,
    status: 200,
    response: segmentSchema,
  },
  deleteSegment: { summary: 'Delete a segment', status: 204 },
  countSegment: {
    summary: 'Count a segment; with a channel also who can be messaged on it',
    query: segmentCountQuerySchema,
    status: 200,
    response: segmentCountSchema,
  },
  listSegmentContacts: {
    summary: 'List the contacts in a segment, newest first',
    query: listSegmentContactsQuerySchema,
    status: 200,
    response: contactListSchema,
  },
  listContactTags: {
    summary: 'List contact tags, alphabetical, with counts',
    query: listContactTagsQuerySchema,
    status: 200,
    response: contactTagListSchema,
  },
  renameContactTag: {
    summary: 'Rename a tag',
    body: renameTagRequestSchema,
    status: 200,
    response: contactTagSchema,
  },
  deleteContactTag: { summary: 'Delete a tag (removed from every contact)', status: 204 },
  listContactFields: {
    summary: 'List the active custom contact fields',
    status: 200,
    response: customFieldListSchema,
  },
  createContactField: {
    summary: 'Create a custom contact field (at most 50)',
    body: createCustomFieldRequestSchema,
    status: 201,
    response: customFieldSchema,
  },
  updateContactField: {
    summary: 'Rename, reorder or change the choices of a custom field',
    body: updateCustomFieldRequestSchema,
    status: 200,
    response: customFieldSchema,
  },
  archiveContactField: { summary: 'Archive a custom field (values kept, hidden)', status: 204 },
  listContactDuplicates: {
    summary: 'Possible duplicate contacts for review',
    query: listDuplicatesQuerySchema,
    status: 200,
    response: duplicateListSchema,
  },
  countContactDuplicates: {
    summary: 'Number of open duplicate flags',
    status: 200,
    response: duplicateCountSchema,
  },
  dismissContactDuplicate: {
    summary: 'Mark a pair as not a duplicate',
    status: 200,
    response: duplicateSchema,
  },
  createContactImport: {
    summary: 'Start a contact import (CSV or XLSX; returns a signed upload link)',
    body: createContactImportRequestSchema,
    status: 201,
    response: createContactImportResponseSchema,
  },
  listContactImports: {
    summary: 'Contact imports, newest first (preview not included)',
    query: listContactImportsQuerySchema,
    status: 200,
    response: contactImportListSchema,
  },
  getContactImport: {
    summary: 'One import: status, preview with suggested mapping, progress and counts',
    status: 200,
    response: contactImportSchema,
  },
  completeContactImport: {
    summary: 'Tell the server the file was uploaded (queues the preview)',
    status: 202,
    response: contactImportSchema,
  },
  startContactImport: {
    summary: 'Confirm the mapping, consent basis per channel and match rule (queues the import)',
    body: startContactImportRequestSchema,
    status: 202,
    response: contactImportSchema,
  },
  cancelContactImport: {
    summary: 'Cancel an import (before it starts, or stop after the current batch)',
    status: 200,
    response: contactImportSchema,
  },
  getConsentAudit: {
    summary:
      'Consent per channel, source and month, and how many contacts can be reached (Owner, Admin)',
    status: 200,
    response: consentAuditSchema,
  },
  exportContactData: {
    summary: 'Everything about one contact as a CSV file: a 15-minute link (Owner, Admin)',
    status: 200,
    response: signedDownloadSchema,
  },
  exportContactConsents: {
    summary: 'The consent proof of one contact as a CSV file: a 15-minute link (Owner, Admin)',
    status: 200,
    response: signedDownloadSchema,
  },
  createContactExport: {
    summary: 'Export contacts or leads to CSV (same filters as the list; Owner, Admin)',
    body: contactFiltersSchema,
    status: 202,
    response: contactExportSchema,
  },
  listContactExports: {
    summary: 'Contact exports, newest first',
    query: listContactExportsQuerySchema,
    status: 200,
    response: contactExportListSchema,
  },
  getContactExport: {
    summary: 'One export (poll while queued or running)',
    status: 200,
    response: contactExportSchema,
  },
  getContactExportLink: {
    summary: 'A 15-minute download link for the export CSV (kept 24 hours)',
    status: 200,
    response: signedDownloadSchema,
  },
  getContactImportErrorReportLink: {
    summary: 'A 15-minute download link for the error report CSV',
    status: 200,
    response: signedDownloadSchema,
  },
  getContact: { summary: 'One contact', status: 200, response: contactSchema },
  updateContact: {
    summary: 'Edit a contact (tags: the whole list)',
    body: updateContactRequestSchema,
    status: 200,
    response: contactSchema,
  },
  deleteContact: { summary: 'Delete a contact (restorable for 30 days)', status: 204 },
  restoreContact: { summary: 'Restore a deleted contact', status: 200, response: contactSchema },
  setContactLeadStatus: {
    summary: 'Set the lead status (customer needs a value)',
    body: setLeadStatusRequestSchema,
    status: 200,
    response: contactSchema,
  },
  listContactTimeline: {
    summary: "The contact's timeline, newest first",
    query: listTimelineQuerySchema,
    status: 200,
    response: contactTimelineSchema,
  },
  addContactNote: {
    summary: 'Add a note to the timeline',
    body: addContactNoteRequestSchema,
    status: 201,
    response: contactTimelineEventSchema,
  },
  listContactConsents: {
    summary: "The contact's consent history, newest first",
    query: listConsentsQuerySchema,
    status: 200,
    response: consentHistorySchema,
  },
  recordContactConsent: {
    summary: 'Record consent or a withdrawal by hand (wording required)',
    body: recordConsentRequestSchema,
    status: 201,
    response: consentRecordSchema,
  },
  eraseContact: {
    summary: 'Delete my data: hide the contact now and erase it for good (Owner, recent sign-in)',
    status: 202,
    response: eraseContactResponseSchema,
  },
  createMediaUpload: {
    summary: 'Request a signed upload URL for a new media asset',
    body: createMediaUploadRequestSchema,
    status: 201,
    response: createMediaUploadResponseSchema,
  },
  listMediaTags: {
    summary: 'List distinct media tags in use',
    status: 200,
    response: mediaTagsResponseSchema,
  },
  listMediaFolders: {
    summary: 'List media folders',
    status: 200,
    response: mediaFoldersResponseSchema,
  },
  createMediaFolder: {
    summary: 'Create a media folder',
    body: createMediaFolderRequestSchema,
    status: 201,
    response: mediaFolderSchema,
  },
  listMedia: {
    summary: 'List media assets with cursor pagination and filters',
    query: mediaListQuerySchema,
    status: 200,
    response: mediaListResponseSchema,
  },
  completeMediaUpload: {
    summary: 'Confirm a media upload and queue processing',
    status: 200,
    response: mediaAssetSchema,
  },
  getMedia: {
    summary: 'Get a single media asset',
    status: 200,
    response: mediaAssetSchema,
  },
  updateMedia: {
    summary: 'Update media asset alt text, tags or folder',
    body: updateMediaRequestSchema,
    status: 200,
    response: mediaAssetSchema,
  },
  deleteMedia: {
    summary: 'Soft-delete a media asset',
    status: 204,
  },
  listSites: {
    summary: 'List the websites and landing sites',
    query: paginationQuerySchema,
    status: 200,
    response: siteListSchema,
  },
  createSite: {
    summary: 'Create a site with an empty home page; theme and WhatsApp number from the Brain',
    body: createSiteRequestSchema,
    status: 201,
    response: siteSchema,
  },
  getSite: {
    summary: 'One site with its draft version and what is published',
    status: 200,
    response: siteSchema,
  },
  updateSite: {
    summary: 'Change a site: name, address part, theme, tracking IDs, WhatsApp button',
    body: updateSiteRequestSchema,
    status: 200,
    response: siteSchema,
  },
  deleteSite: { summary: 'Delete a site that was never published (?draftVersion=)', status: 204 },
  listSitePages: {
    summary: 'The pages of a site, menu first',
    status: 200,
    response: sitePageListSchema,
  },
  createSitePage: {
    summary: 'Add a page (landing and campaign pages under /offers/)',
    body: createPageRequestSchema,
    status: 201,
    response: pageSchema,
  },
  updateSiteNavigation: {
    summary: 'Set the menu: these pages in this order',
    body: updateNavigationRequestSchema,
    status: 200,
    response: sitePageListSchema,
  },
  getSitePage: { summary: 'One page with its sections', status: 200, response: pageSchema },
  updateSitePage: {
    summary: 'Change a page: title, path, hidden, SEO, WhatsApp message',
    body: updatePageRequestSchema,
    status: 200,
    response: pageSchema,
  },
  duplicateSitePage: {
    summary: 'Copy a page with its sections to a new path',
    body: duplicatePageRequestSchema,
    status: 201,
    response: pageSchema,
  },
  deleteSitePage: { summary: 'Delete a page (?draftVersion=); the home page stays', status: 204 },
  addPageSection: {
    summary: 'Add a section, or a copy of a template',
    body: addSectionRequestSchema,
    status: 201,
    response: pageSchema,
  },
  reorderPageSections: {
    summary: 'Put the sections of a page in a new order',
    body: reorderSectionsRequestSchema,
    status: 200,
    response: pageSchema,
  },
  updatePageSection: {
    summary: 'Change a section or hide it',
    body: updateSectionRequestSchema,
    status: 200,
    response: pageSchema,
  },
  duplicatePageSection: {
    summary: 'Copy a section below itself',
    body: duplicateSectionRequestSchema,
    status: 201,
    response: pageSchema,
  },
  deletePageSection: {
    summary: 'Delete a section (?draftVersion=)',
    status: 200,
    response: pageSchema,
  },
  listSectionTemplates: {
    summary: "Starter templates and the business's own",
    query: sectionTemplateListQuerySchema,
    status: 200,
    response: sectionTemplateListSchema,
  },
  createSectionTemplate: {
    summary: 'Save a section as a template',
    body: createSectionTemplateRequestSchema,
    status: 201,
    response: sectionTemplateSchema,
  },
  deleteSectionTemplate: { summary: 'Delete a saved template', status: 204 },
  generateSite: {
    summary:
      'Write the draft pages with AI from the accepted Brain (heavy task content.website, per page): 428 AI_CONFIRM_REQUIRED with the estimate until confirmed; 409 draft_changed, generation_running; 400 nothing_to_generate',
    body: generateSiteRequestSchema,
    status: 202,
    response: siteGenerationSchema,
  },
  getSiteGeneration: {
    summary:
      'The site’s latest AI generation (read again every 3 seconds until done or failed); 404 when none',
    status: 200,
    response: siteGenerationSchema,
  },
  publishSite: {
    summary:
      'Publish the draft through the action gateway (site.publish, D33): Owner or Admin get 409 confirmation_required with the summary, then confirm; an Editor’s waits in the Approvals inbox. 409 draft_changed; 503 until published-site storage is set up',
    body: publishSiteRequestSchema,
    status: 202,
    response: actionResultSchema,
  },
  listSiteVersions: {
    summary: 'Published versions of the site, newest first; `live` marks the one visitors see',
    status: 200,
    response: siteVersionListSchema,
  },
  rollbackSite: {
    summary:
      'Publish an earlier version again, as a new version, through the action gateway (same confirmation and approval as a publish)',
    body: rollbackSiteRequestSchema,
    status: 202,
    response: actionResultSchema,
  },
  listSiteDomains: {
    summary:
      'The site’s own domains with their DNS records, rewrite rules and state, and the modes to offer first for the scanned site platform',
    status: 200,
    response: siteDomainListSchema,
  },
  addSiteDomain: {
    summary:
      'Connect a domain (Owner, Admin): added to the sites Vercel project and checked once; 409 domain_exists, domain_taken; 400 origin_not_public; 503 until Vercel is set up',
    body: addDomainRequestSchema,
    status: 201,
    response: siteDomainSchema,
  },
  getSiteDomain: { summary: 'One domain', status: 200, response: siteDomainSchema },
  updateSiteDomain: {
    summary:
      'Change the mode or the own server (Owner, Admin); for a live domain it waits as pendingChange until it goes live again',
    body: updateDomainRequestSchema,
    status: 200,
    response: siteDomainSchema,
  },
  checkSiteDomain: {
    summary: 'Check DNS, the certificate and the own server now',
    status: 200,
    response: siteDomainSchema,
  },
  goLiveSiteDomain: {
    summary:
      'Put the domain live through the action gateway (domain.go_live): Owner or Admin confirm the summary (409 confirmation_required), an Editor’s waits in the Approvals inbox; 409 domain_not_ready, site_not_published, domain_taken',
    body: domainGoLiveRequestSchema,
    status: 202,
    response: actionResultSchema,
  },
  deleteSiteDomain: {
    summary: 'Remove the domain: off the website at once, the address given up (Owner, Admin)',
    status: 204,
  },
  listPublishedPages: {
    summary:
      'Pages visitors can open now (live versions), with their full address on the site’s main domain; ?kind=offers (default): landing and campaign pages, for the ad wizard',
    status: 200,
    response: publishedPageLinkListSchema,
  },
  listForms: {
    summary: 'The business’s forms, with the pages that show them',
    status: 200,
    response: formListSchema,
  },
  createForm: {
    summary:
      'Create a form (Owner, Admin, Editor). The consent wording is ours; it reaches visitors at the next publish. 409 form_limit_reached',
    body: createFormRequestSchema,
    status: 201,
    response: formSchema,
  },
  getForm: { summary: 'One form', status: 200, response: formSchema },
  updateForm: {
    summary:
      'Change a form (Owner, Admin, Editor); visitors see it at the next publish. 409 draft_changed',
    body: updateFormRequestSchema,
    status: 200,
    response: formSchema,
  },
  deleteForm: {
    summary: 'Delete a form (?version=). 409 form_in_use while a page or a live site shows it',
    status: 204,
  },
  listFormSubmissions: {
    summary:
      'A form’s submissions, newest first; spam is kept with its reason only, never the IP address',
    status: 200,
    response: formSubmissionListSchema,
  },
  writePageSectionWithAi: {
    summary:
      'A proposal of one section’s words from a wish (content.everyday); saves nothing. 400 section_not_ai_writable; 409 draft_changed, ai_no_proposal',
    body: writeSectionWithAiRequestSchema,
    status: 200,
    response: writeSectionWithAiResponseSchema,
  },
  getMetaConnection: {
    summary: 'The Meta (Facebook) connection and its token health; never a token',
    status: 200,
    response: metaConnectionSchema,
  },
  startMetaConnection: {
    summary:
      "Start Connect with Facebook: Meta's login address with a 10-minute state (Owner, recent sign-in)",
    body: startMetaConnectionRequestSchema,
    status: 200,
    response: startMetaConnectionResponseSchema,
  },
  completeMetaConnection: {
    summary:
      'Finish Connect with Facebook with the code and state from the callback (Owner, recent sign-in)',
    body: completeMetaConnectionRequestSchema,
    status: 200,
    response: metaConnectionSchema,
  },
  disconnectMeta: {
    summary:
      'Disconnect Meta: token deleted from the vault, assets and defaults cleared (Owner, recent sign-in)',
    status: 200,
    response: metaConnectionSchema,
  },
  listMetaAssets: {
    summary: 'The connected Meta assets (our copy) with the ad account checks',
    status: 200,
    response: connectedAssetsSchema,
  },
  updateMetaAssetSelection: {
    summary: 'Choose which connected assets Marketing OS uses (Owner, recent sign-in)',
    body: updateAssetSelectionRequestSchema,
    status: 200,
    response: connectedAssetsSchema,
  },
  refreshMetaAssets: {
    summary: 'Re-read the assets and ad account checks from Meta (a job)',
    status: 202,
    response: refreshConnectedAssetsResponseSchema,
  },
  getMetaDefaults: {
    summary: 'The default ad account and Facebook Page',
    status: 200,
    response: metaDefaultsSchema,
  },
  updateMetaDefaults: {
    summary: 'Set the default ad account and Facebook Page (Owner, Admin)',
    body: updateMetaDefaultsRequestSchema,
    status: 200,
    response: metaDefaultsSchema,
  },
  getAdSpendLimit: {
    summary:
      'The monthly spend limit of an ad account, in its currency, with a suggested value and where it comes from',
    status: 200,
    response: adSpendLimitSchema,
  },
  setAdSpendLimit: {
    summary:
      'Set the monthly spend limit of an ad account (Owner, Admin); the action gateway enforces it for every campaign of that ad account',
    body: updateAdSpendLimitRequestSchema,
    status: 200,
    response: adSpendLimitSchema,
  },
  subscribeLeadWebhook: {
    summary:
      "Send this Page's leads to the business (Owner, Admin): the Page as it is now, leadWebhookStatus subscribed or failed with leadWebhookFailure; 409 page_already_linked when another business receives them",
    body: z.strictObject({}),
    status: 200,
    response: connectedAssetSchema,
  },
  unsubscribeLeadWebhook: {
    summary: "Stop sending this Page's leads to the business (Owner, Admin)",
    status: 200,
    response: connectedAssetSchema,
  },
  listLeadForms: {
    summary: 'Lead forms (Meta instant forms), newest first',
    query: listLeadFormsQuerySchema,
    status: 200,
    response: leadFormListSchema,
  },
  createLeadForm: {
    summary:
      'Create a lead form on a Facebook Page (Owner, Admin, Editor); 409 page_not_selected or page_token_missing',
    body: createLeadFormRequestSchema,
    status: 201,
    response: leadFormSchema,
  },
  refreshLeadForms: {
    summary: 'Read the forms already on a Page into the list (Owner, Admin, Editor)',
    body: refreshLeadFormsRequestSchema,
    status: 200,
    response: leadFormListSchema,
  },
  getLeadForm: { summary: 'One lead form', status: 200, response: leadFormSchema },
  listLeads: {
    summary: 'The leads inbox: leads from Meta instant forms, newest first, with filters',
    query: listLeadsQuerySchema,
    status: 200,
    response: leadListSchema,
  },
  getLead: {
    summary: 'One lead, with its answers while they are kept (30 days)',
    status: 200,
    response: leadSchema,
  },
  listCampaignDrafts: {
    summary: 'Campaign drafts of the wizard, newest first; step statuses as of the last save',
    query: listCampaignDraftsQuerySchema,
    status: 200,
    response: campaignDraftListSchema,
  },
  createCampaignDraft: {
    summary:
      'Start a campaign draft for an ad account (Owner, Admin, Editor); 409 ad_account_not_selected. Creates nothing on Meta',
    body: createCampaignDraftRequestSchema,
    status: 201,
    response: campaignDraftSchema,
  },
  getCampaignDraft: {
    summary: 'One campaign draft, checked again against today and the current spend limit',
    status: 200,
    response: campaignDraftSchema,
  },
  saveCampaignDraftStep: {
    summary:
      'Save step `campaign`, `ad_set`, `ad` or `lead_collection` (the body shapes in this order); only the fields sent change, broken rules are saved and listed in `issues`. Other steps: 409 step_not_available',
    body: z.union([
      saveCampaignStepRequestSchema,
      saveAdSetStepRequestSchema,
      saveAdStepRequestSchema,
      saveLeadCollectionStepRequestSchema,
    ]),
    status: 200,
    response: campaignDraftSchema,
  },
  deleteCampaignDraft: {
    summary: 'Delete a campaign draft (Owner, Admin, Editor); 409 draft_submitted',
    status: 204,
  },
  searchTargetingLocations: {
    summary: 'Search countries, states, cities and postcodes in Meta’s list',
    query: searchLocationsQuerySchema,
    status: 200,
    response: locationSearchResultSchema,
  },
  searchTargetingInterests: {
    summary: 'Search interests in Meta’s list',
    query: searchInterestsQuerySchema,
    status: 200,
    response: interestSearchResultSchema,
  },
  listSavedAudiences: {
    summary: 'The audiences saved in the draft’s ad account',
    status: 200,
    response: savedAudienceListSchema,
  },
  getAudienceEstimate: {
    summary:
      'How many people the saved step 2 could reach; always 200, without numbers when Meta has none',
    status: 200,
    response: audienceEstimateSchema,
  },
  recheckCampaignDraft: {
    summary:
      'Check the pre-launch checklist again: opens the landing page once more and returns the draft (Owner, Admin, Editor)',
    status: 200,
    response: campaignDraftSchema,
  },
  listAdVideoThumbnails: {
    summary:
      'The still pictures Facebook suggests for the video of step 3 (Owner, Admin, Editor); 409 video_not_ready until the video is ready. The addresses expire',
    status: 200,
    response: adVideoThumbnailListSchema,
  },
  writeAdCopy: {
    summary:
      'Three AI variants of the ad’s texts from the accepted Business Brain, each with a reason (Owner, Admin, Editor); saves nothing. 503 ai_paused, ai_unavailable, ai_answer_unusable; 409 brain_too_empty',
    body: writeAdCopyRequestSchema,
    status: 200,
    response: adCopySchema,
  },
  suggestAudiences: {
    summary:
      'Up to three AI audience suggestions with reasons; `apply` is the body to save step `ad_set` with. Saves nothing',
    status: 200,
    response: audienceSuggestionsSchema,
  },
  checkAdPolicy: {
    summary:
      'AI check of the saved ad texts against Facebook’s advertising rules: advice, never a block; kept with the draft until the texts change. 409 no_ad_text',
    status: 200,
    response: adPolicyCheckSchema,
  },
  submitCampaignDraft: {
    summary:
      'Submit a campaign draft for publishing (Owner, Admin: starts at once; Editor: waits for approval). Submitting twice gives the same campaign. 409 checklist_not_ready (`details.items`), monthly_spend_limit_exceeded, monthly_spend_limit_not_set, currency_not_supported, draft_submitted',
    body: submitCampaignDraftServerSchema,
    status: 202,
    response: campaignSchema,
  },
  listCampaigns: {
    summary:
      'Submitted campaigns, newest first, with spend and leads (`from`, `to`: days of the ad account; they change the numbers, not the list) and warnings per ad account',
    query: listCampaignsQuerySchema,
    status: 200,
    response: campaignListSchema,
  },
  getCampaign: {
    summary:
      'One campaign with its publish status, ad sets, ads and their numbers; read it every few seconds while `inProgress` is true',
    query: getCampaignQuerySchema,
    status: 200,
    response: campaignSchema,
  },
  retryCampaign: {
    summary:
      'Go on publishing from the step that failed (Owner, Admin, Editor); never makes anything twice. 409 campaign_state, monthly_spend_limit_exceeded',
    status: 202,
    response: campaignSchema,
  },
  deleteCreatedCampaign: {
    summary:
      'Delete on Facebook what was made of a campaign that never ran, and open its draft again (Owner, Admin, Editor). 409 campaign_state',
    status: 202,
    response: campaignSchema,
  },
  recheckCampaignPayment: {
    summary:
      'Look again for a payment method after Meta’s payment window; found: the publish goes on by itself. 409 campaign_state',
    status: 200,
    response: campaignSchema,
  },
  pauseCampaign: {
    summary:
      'Pause a running campaign at once (Owner, Admin, Editor), also when publishing is switched off. Done when `change` is null and the status is `paused`. 409 campaign_state',
    status: 202,
    response: campaignSchema,
  },
  resumeCampaign: {
    summary:
      'Switch a paused campaign on again (Owner, Admin, Editor), after the monthly limit, payment and checklist are checked again. 409 campaign_state, change_in_progress, change_pending, monthly_spend_limit_exceeded, monthly_spend_limit_not_set',
    status: 202,
    response: campaignSchema,
  },
  updateCampaignBudget: {
    summary:
      'Change the budget of a running or paused campaign (Owner, Admin, Editor). A cut goes through; a raise of more than 20 % or ₹2,000 in a day by an Editor waits for approval: `pendingApproval`. 409 campaign_state, change_in_progress, change_pending, budget_changed, monthly_spend_limit_exceeded',
    body: updateCampaignBudgetRequestSchema,
    status: 202,
    response: campaignSchema,
  },
  pauseAllCampaigns: {
    summary:
      'Emergency stop (Owner, Admin): pause every campaign of the business, or of one ad account, also when publishing is switched off. 404 for an ad account the business does not have',
    body: pauseAllCampaignsRequestSchema,
    status: 202,
    response: pauseAllCampaignsResponseSchema,
  },
  getMetaDashboard: {
    summary:
      'The Meta Ads dashboard, from our own tables (never a live call): numbers per currency with the period before, by day and by campaign, best and worst, warnings, the month against its limit, the newest leads. Without days: the last 30',
    query: metaDashboardQuerySchema,
    status: 200,
    response: metaDashboardSchema,
  },
  explainMetaMetric: {
    summary:
      'AI explains a number of the dashboard in plain words, with up to 3 suggestions (Owner, Admin, Editor); the same question is free for 24 hours. 400 currency_required; 409 no_numbers; 503 ai_paused, ai_unavailable, ai_answer_unusable',
    body: explainMetaMetricRequestSchema,
    status: 200,
    response: metaMetricExplanationSchema,
  },
  listScheduledTasks: {
    summary:
      'Scheduled tasks (Module 6), soonest next run first; system tasks only with includeSystem=true',
    query: listScheduledTasksQuerySchema,
    status: 200,
    response: scheduledTaskListSchema,
  },
  getScheduledTask: {
    summary: 'One scheduled task',
    status: 200,
    response: scheduledTaskSchema,
  },
  pauseScheduledTask: {
    summary: 'Pause a scheduled task (Owner, Admin, Editor)',
    status: 200,
    response: scheduledTaskSchema,
  },
  resumeScheduledTask: {
    summary:
      'Resume a paused task; 202 when its approved time passed and the run now waits for approval',
    status: 200,
    response: scheduledTaskSchema,
    pendingApproval: true,
  },
  rescheduleScheduledTask: {
    summary:
      'Move a task to a new time (UTC, in the future); 202 when the change waits for approval',
    body: rescheduleTaskRequestSchema,
    status: 200,
    response: scheduledTaskSchema,
    pendingApproval: true,
  },
  cancelScheduledTask: {
    summary: 'Cancel a scheduled, paused or failed task',
    status: 200,
    response: scheduledTaskSchema,
  },
  runScheduledTaskNow: {
    summary: 'Run a task now (once, even on a double click); 202 when it waits for approval',
    status: 200,
    response: scheduledTaskSchema,
    pendingApproval: true,
  },
  retryScheduledTask: {
    summary: 'Run a failed task again; 202 when it waits for approval',
    status: 200,
    response: scheduledTaskSchema,
    pendingApproval: true,
  },
};

type JsonObject = Record<string, unknown>;

function schemaOf(schema: z.ZodType, io: 'input' | 'output'): JsonObject {
  const json = z.toJSONSchema(schema, { io, unrepresentable: 'any' }) as JsonObject;
  delete json.$schema;
  return json;
}

const ERROR_RESPONSE = { $ref: '#/components/responses/Error' };

function responsesFor(doc: OperationDoc, errors: readonly number[]): JsonObject {
  const success: JsonObject =
    doc.response === undefined
      ? { description: 'Done (no body)' }
      : {
          description: 'Success',
          content: { 'application/json': { schema: schemaOf(doc.response, 'output') } },
        };
  const pending: JsonObject =
    doc.pendingApproval === true && doc.response !== undefined
      ? {
          '202': {
            description: 'Waits for approval: the item unchanged, with the pending change',
            content: { 'application/json': { schema: schemaOf(doc.response, 'output') } },
          },
        }
      : {};
  return {
    [String(doc.status)]: success,
    ...pending,
    ...Object.fromEntries(errors.map((status) => [String(status), ERROR_RESPONSE])),
  };
}

function queryParameters(query: z.ZodObject | undefined): JsonObject[] {
  if (query === undefined) return [];
  const json = schemaOf(query, 'input') as { properties?: JsonObject; required?: string[] };
  return Object.entries(json.properties ?? {}).map(([name, schema]) => ({
    name,
    in: 'query',
    required: json.required?.includes(name) ?? false,
    schema,
  }));
}

const IDEMPOTENCY_PARAMETER = {
  name: IDEMPOTENCY_KEY_HEADER,
  in: 'header',
  required: false,
  description:
    'Optional (D15). A 2xx is replayed for 24 hours with Idempotent-Replayed: true; the same key with a different request is 409 CONFLICT.',
  schema: { type: 'string' },
};

/** Builds one operation object. */
function operation(
  id: string,
  doc: OperationDoc,
  extra: {
    tags: string[];
    description: string;
    idempotent?: boolean;
    pathParams: string[];
    errors: number[];
    secured: boolean;
  },
): JsonObject {
  const parameters = [
    ...extra.pathParams.map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: name === 'task' ? { type: 'string' } : { type: 'string', format: 'uuid' },
    })),
    ...queryParameters(doc.query),
    ...(extra.idempotent === true ? [IDEMPOTENCY_PARAMETER] : []),
  ];
  return {
    operationId: id,
    summary: doc.summary,
    description: extra.description,
    tags: extra.tags,
    ...(extra.secured ? {} : { security: [] }),
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(doc.body === undefined
      ? {}
      : {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: schemaOf(doc.body, 'input') } },
          },
        }),
    responses: responsesFor(doc, extra.errors),
  };
}

function tagOf(route: BusinessRouteSpec): string {
  const first = route.path.split('/')[1] ?? '';
  switch (first) {
    case '':
      return 'Businesses';
    case 'members':
    case 'invitations':
      return 'Team';
    case 'ai':
    case 'jobs':
      return 'AI and jobs';
    case 'actions':
    case 'approvals':
      return 'Approvals';
    case 'notifications':
      return 'Notifications';
    case 'activity':
      return 'Activity log';
    case 'brain':
      return 'Business Brain';
    case 'lead-forms':
    case 'leads':
      return 'Leads';
    case 'campaign-drafts':
    case 'campaigns':
    case 'meta':
      return 'Campaigns';
    default:
      return 'Other';
  }
}

/** `/members/:memberId` → `/members/{memberId}`. */
function openApiPath(path: string): string {
  return path.replace(/:(\w+)/g, '{$1}');
}

export function buildOpenApiDocument(): JsonObject {
  const paths: Record<string, JsonObject> = {
    '/health': {
      get: operation(
        'health',
        { summary: 'The process is up', status: 200, response: healthResponseSchema },
        {
          tags: ['Health'],
          description: 'No sign-in. No dependency checks.',
          pathParams: [],
          errors: [],
          secured: false,
        },
      ),
    },
    '/ready': {
      get: operation(
        'ready',
        {
          summary: 'PostgreSQL and Redis are reachable',
          status: 200,
          response: readyResponseSchema,
        },
        {
          tags: ['Health'],
          description:
            'No sign-in. 503 SERVICE_UNAVAILABLE with details.checks when a dependency is down.',
          pathParams: [],
          errors: [503],
          secured: false,
        },
      ),
    },
    '/me': {
      get: operation(
        'getMe',
        {
          summary: 'My profile and every business I belong to, with my role',
          status: 200,
          response: meResponseSchema,
        },
        {
          tags: ['Me'],
          description: 'Signed in.',
          pathParams: [],
          errors: [401, 429, 503],
          secured: true,
        },
      ),
    },
    '/businesses': {
      post: operation(
        'createBusiness',
        {
          summary: 'Create a business; I become its Owner',
          body: createBusinessRequestSchema,
          status: 201,
          response: businessSchema,
        },
        {
          tags: ['Businesses'],
          description: 'Signed in.',
          idempotent: true,
          pathParams: [],
          errors: [400, 401, 409, 429, 503],
          secured: true,
        },
      ),
    },
    '/invitations/accept': {
      post: operation(
        'acceptInvitation',
        {
          summary: 'Accept an invitation with the token from the email link',
          body: acceptInvitationRequestSchema,
          status: 200,
          response: acceptInvitationResponseSchema,
        },
        {
          tags: ['Team'],
          description:
            'Signed in; rate-limited. Unknown or wrong token: 404. Used, cancelled or expired: 409 with details.reason. Another email: 403 email_mismatch.',
          idempotent: true,
          pathParams: [],
          errors: [400, 401, 403, 404, 409, 429, 503],
          secured: true,
        },
      ),
    },
  };

  // Meta's lead webhook (day 16): public, called by Meta's servers only.
  paths['/webhooks/meta'] = {
    get: {
      operationId: 'verifyMetaWebhook',
      summary: "Meta's webhook handshake: echoes hub.challenge when hub.verify_token matches",
      description:
        'No sign-in. Called by Meta when the webhook is set up in the App Dashboard. A wrong token: 403.',
      tags: ['Webhooks'],
      security: [],
      parameters: ['hub.mode', 'hub.verify_token', 'hub.challenge'].map((name) => ({
        name,
        in: 'query',
        required: true,
        schema: { type: 'string' },
      })),
      responses: {
        '200': {
          description: 'The challenge, as text',
          content: { 'text/plain': { schema: { type: 'string' } } },
        },
        '403': { $ref: '#/components/responses/Error' },
        '503': { $ref: '#/components/responses/Error' },
      },
    },
    post: operation(
      'receiveMetaWebhook',
      {
        summary: "Meta's change notification (Page leadgen): stored and queued, answered at once",
        status: 200,
        response: z.strictObject({}),
      },
      {
        tags: ['Webhooks'],
        description:
          'No sign-in. Signed by Meta: X-Hub-Signature-256 (HMAC-SHA256 of the raw body with our app secret); bad or missing: 401. A repeat of a lead is ignored. Leads of a Page no business receives are ignored. 503 when the database is down (Meta retries).',
        pathParams: [],
        errors: [400, 401, 503],
        secured: false,
      },
    ),
  };

  // Forms on customers' websites (day 27): public, called by the visitor's browser from a live site.
  const publicForm = {
    tags: ['Webhooks'],
    pathParams: ['formId'],
    secured: false,
  };
  paths['/public/forms/{formId}/start'] = {
    post: operation(
      'startPublicForm',
      {
        summary:
          'A signed start token, when the form is first shown; the fill time is measured with it',
        status: 200,
        response: formStartResponseSchema,
      },
      {
        ...publicForm,
        description:
          'No sign-in. The business and site come from the Origin (the site’s live domain); CORS allows only that origin, without credentials. Unknown origin, a form that is not on the live site: 404.',
        errors: [404, 503],
      },
    ),
  };
  paths['/public/forms/{formId}/submissions'] = {
    post: operation(
      'submitPublicForm',
      {
        summary: 'A visitor’s answers: always 202 received, also for spam and repeats',
        body: publicFormSubmitRequestSchema,
        status: 202,
        response: publicFormSubmitResponseSchema,
      },
      {
        ...publicForm,
        description:
          'No sign-in. The business from the Origin, the form from the site’s live version; the body never names a business. 400 with details.fields (a message per field key). 5 a minute per IP and form, 60 a minute per form: 429. Body at most 64 KB.',
        errors: [400, 404, 413, 429, 503],
      },
    ),
  };

  // The forwarder of the shared Meta app (day 22): between our own deployments only.
  const forwarder = (
    operationId: string,
    doc: { summary: string; body: z.ZodType; response: z.ZodType },
    side: 'hub' | 'spoke',
    errors: number[],
  ) => ({
    post: operation(
      operationId,
      { ...doc, status: 200 },
      {
        tags: ['Forwarder'],
        description: `Between our own deployments, never for the web app. Signed with the spoke's secret (X-Forwarder-Spoke, -Time, -Nonce, -Signature); wrong, old or repeated: 401. 404 unless this deployment is a ${side} (FORWARDER_MODE, off by default).`,
        pathParams: [],
        errors: [400, 401, 404, ...errors, 503],
        secured: false,
      },
    ),
  });
  paths['/forwarder/pages/claim'] = forwarder(
    'claimForwarderPage',
    {
      summary: 'A spoke claims a Page before its leads are turned on; taken: 409',
      body: claimPageSchema,
      response: z.strictObject({}),
    },
    'hub',
    [409],
  );
  paths['/forwarder/pages/release'] = forwarder(
    'releaseForwarderPages',
    {
      summary: 'A spoke gives Pages back',
      body: pageListSchema,
      response: z.strictObject({}),
    },
    'hub',
    [],
  );
  paths['/forwarder/pages/sync'] = forwarder(
    'syncForwarderPages',
    {
      summary: 'A spoke names all its Pages; the answer lists those that belong to another one',
      body: pageListSchema,
      response: syncResultSchema,
    },
    'hub',
    [],
  );
  paths['/forwarder/events'] = forwarder(
    'receiveForwardedEvent',
    {
      summary: "The hub passes on Meta's event: a lead (IDs only) or an app removal (hashes only)",
      body: forwardedEventSchema,
      response: forwardedResultSchema,
    },
    'spoke',
    [],
  );

  for (const route of BUSINESS_ROUTES as readonly BusinessRouteSpec[]) {
    const doc = BUSINESS_DOCS[route.operation as BusinessOperation];
    const path = `/businesses/{businessId}${openApiPath(route.path)}`;
    const pathParams = [
      'businessId',
      ...[...route.path.matchAll(/:(\w+)/g)].map((m) => m[1] ?? ''),
    ];
    const description = [
      `Permission: \`${route.permission}\`.`,
      route.recentLogin === true
        ? 'Needs a sign-in within the last 10 minutes (403 reauth_required).'
        : '',
      'Another business, or a row of another business: 404 NOT_FOUND with no data.',
    ]
      .filter((line) => line !== '')
      .join(' ');
    paths[path] = {
      ...paths[path],
      [route.method.toLowerCase()]: operation(route.operation, doc, {
        tags: [tagOf(route)],
        description,
        ...(route.idempotent === true ? { idempotent: true } : {}),
        pathParams,
        errors: [
          ...(doc.body !== undefined || doc.query !== undefined || pathParams.length > 1
            ? [400]
            : []),
          401,
          403,
          404,
          409,
          429,
          503,
        ],
        secured: true,
      }),
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'Marketing OS API',
      version: 'v1',
      description: [
        'Base path `/api/v1`. JSON is camelCase; dates are ISO 8601 in UTC; money is `{ amountMinor, currency }`.',
        'Lists use cursor pagination: `?cursor=…&limit=` (default 20, max 100) and return `{ data, nextCursor }`.',
        'Errors: `{ error: { code, message, details?, requestId } }`. Every response has `X-Request-Id`.',
        'Generated from packages/contracts (Zod) and the route registry.',
      ].join('\n\n'),
    },
    servers: [{ url: '/api/v1' }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: {
        bearer: {
          type: 'http',
          scheme: 'bearer',
          description: 'Clerk session token (D1).',
        },
      },
      responses: {
        Error: {
          description: 'Error in the one format (see ERROR_CODES)',
          headers: { [REQUEST_ID_HEADER]: { schema: { type: 'string' } } },
          content: { 'application/json': { schema: schemaOf(apiErrorSchema, 'output') } },
        },
      },
    },
    paths,
  };
}
