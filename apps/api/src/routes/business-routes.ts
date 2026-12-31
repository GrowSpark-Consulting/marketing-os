/**
 * The route registry for business routes: `/api/v1/businesses/{businessId}/…` (D5).
 *
 * Every business route is declared here, with the permission it needs, and the router is built only
 * from this table: a route cannot be added without a permission, and the route-wide isolation suite
 * (day 7; business-routes.isolation.test.ts) walks this same list to prove that every route answers
 * 404 with no data for a business the caller does not belong to.
 *
 * Order per request: authenticate → requireBusiness → requirePermission(permission)
 * → requireRecentLogin (when `recentLogin`) → Idempotency-Key (when `idempotent`) → handlers.
 *
 * Owner-only actions (`business.owner`: connected accounts, delete business, transfer ownership)
 * must also set `recentLogin: true` (CLAUDE.md rule 12); the router refuses to start otherwise.
 * Connected-account routes spread CONNECTED_ACCOUNT_CHANGE (auth/connected-account-change.ts).
 */
import type { Permission } from '@marketing-os/contracts';
import { Router, type RequestHandler } from 'express';
import { signedIn } from '../auth/authenticate.js';
import { RATE_LIMITS, rateLimit } from '../auth/rate-limit.js';
import { createSegmentHandlers } from './contact-segments.js';
import { requireBusiness } from '../auth/require-business.js';
import { refuseWhileLocked } from '../auth/refuse-while-locked.js';
import { requirePermission } from '../auth/require-permission.js';
import { requireRecentLogin } from '../auth/require-recent-login.js';
import { CONNECTED_ACCOUNT_CHANGE } from '../auth/connected-account-change.js';
import { businessIdempotency, userIdempotency } from '../middleware/idempotency.js';
import { listActivityHandler } from './activity.js';
import {
  aiTestHandler,
  estimateAiHandler,
  getAiPauseHandler,
  getAiUsageHandler,
  listAiRemindersHandler,
  muteAiReminderHandler,
  unmuteAiReminderHandler,
  updateAiPauseHandler,
} from './ai.js';
import {
  approveHandler,
  cancelApprovalHandler,
  executeActionHandler,
  getApprovalHandler,
  listApprovalsHandler,
  listNotificationsHandler,
  getNotificationPreferencesHandler,
  markAllNotificationsReadHandler,
  updateNotificationPreferencesHandler,
  markNotificationReadHandler,
  rejectHandler,
  unreadCountHandler,
} from './approvals.js';
import {
  acceptBrainDraftsHandler,
  getBrainCompletenessHandler,
  getBrainHandler,
  rejectBrainDraftsHandler,
  writeBrainFieldHandler,
  updateBrainHandler,
} from './brain.js';
import {
  completeBrochureHandler,
  confirmBrochureHandler,
  createBrochureHandler,
  deleteBrochureHandler,
  getBrochureFoundItemsHandler,
  getBrochureHandler,
} from './brain-brochures.js';
import { brainItemHandlers } from './brain-items.js';
import { businessDeletionHandlers } from './business-deletion.js';
import { createBusinessHandler, getBusinessHandler, updateBusinessHandler } from './businesses.js';
import type { RouteDependencies } from './deps.js';
import {
  completeMetaConnectionHandler,
  disconnectMetaHandler,
  getMetaConnectionHandler,
  getMetaDefaultsHandler,
  listMetaAssetsHandler,
  refreshMetaAssetsHandler,
  startMetaConnectionHandler,
  updateMetaAssetSelectionHandler,
  updateMetaDefaultsHandler,
} from './meta-connection.js';
import { dashboardSummaryHandler } from './dashboard.js';
import {
  addNoteHandler,
  createContactHandler,
  deleteContactHandler,
  getContactHandler,
  listContactsHandler,
  listTimelineHandler,
  restoreContactHandler,
  setLeadStatusHandler,
  updateContactHandler,
} from './contacts.js';
import { listConsentsHandler, recordConsentHandler } from './contact-consents.js';
import { eraseContactHandler } from './contact-erase.js';
import { consentAuditHandler, contactFileHandler } from './contact-rights.js';
import {
  countDuplicatesHandler,
  dismissDuplicateHandler,
  listDuplicatesHandler,
} from './contact-duplicates.js';
import {
  archiveCustomFieldHandler,
  createCustomFieldHandler,
  deleteContactTagHandler,
  listContactTagsHandler,
  listCustomFieldsHandler,
  renameContactTagHandler,
  updateCustomFieldHandler,
} from './contact-settings.js';
import {
  answerOnboardingHandler,
  backOnboardingHandler,
  confirmOnboardingScanHandler,
  finishOnboardingHandler,
  getOnboardingHandler,
  getOnboardingScanHandler,
  onboardingSuggestedChoiceHandler,
  onboardingSuggestionsHandler,
  retryOnboardingScanHandler,
  skipOnboardingHandler,
  writeOnboardingAnswerHandler,
} from './onboarding.js';
import {
  createInvitationHandler,
  listInvitationsHandler,
  revokeInvitationHandler,
} from './invitations.js';
import {
  contactExportLinkHandler,
  createContactExportHandler,
  getContactExportHandler,
  listContactExportsHandler,
} from './contact-exports.js';
import {
  cancelContactImportHandler,
  completeContactImportHandler,
  contactImportErrorReportLinkHandler,
  createContactImportHandler,
  getContactImportHandler,
  listContactImportsHandler,
  startContactImportHandler,
} from './contact-imports.js';
import { getJobHandler } from './jobs.js';
import { getAdSpendLimitHandler, setAdSpendLimitHandler } from './ad-spend.js';
import { getAutonomyHandler, updateAutonomyHandler } from './autonomy.js';
import {
  getLeadResponseSettingsHandler,
  updateLeadResponseSettingsHandler,
} from './lead-response-settings.js';
import { campaignDraftHandlers } from './campaign-drafts.js';
import { campaignHandlers } from './campaigns.js';
import { mainDashboardHandlers } from './main-dashboard.js';
import { metaDashboardHandlers } from './meta-dashboard.js';
import { leadFormHandlers } from './lead-forms.js';
import { scheduledTaskHandlers } from './scheduled-tasks.js';
import { listMembersHandler, removeMemberHandler, updateMemberHandler } from './members.js';
import {
  completeMediaUploadHandler,
  createMediaFolderHandler,
  createMediaUploadHandler,
  deleteMediaHandler,
  getMediaHandler,
  listMediaFoldersHandler,
  listMediaHandler,
  listMediaTagsHandler,
  updateMediaHandler,
} from '../modules/media/handlers.js';
import {
  addSectionHandler,
  createPageHandler,
  createSectionTemplateHandler,
  createSiteHandler,
  deletePageHandler,
  deleteSectionHandler,
  deleteSectionTemplateHandler,
  deleteSiteHandler,
  duplicatePageHandler,
  duplicateSectionHandler,
  getPageHandler,
  getSiteHandler,
  listPagesHandler,
  listSectionTemplatesHandler,
  listSitesHandler,
  reorderSectionsHandler,
  updateNavigationHandler,
  updatePageHandler,
  updateSectionHandler,
  updateSiteHandler,
} from '../modules/website/handlers.js';
import {
  generateSiteHandler,
  getGenerationHandler,
  writeSectionWithAiHandler,
} from '../modules/website/generation.js';
import {
  listVersionsHandler,
  publishSiteHandler,
  rollbackSiteHandler,
} from '../modules/website/publishing.js';
import {
  addDomainHandler,
  checkDomainHandler,
  deleteDomainHandler,
  getDomainHandler,
  goLiveDomainHandler,
  listDomainsHandler,
  updateDomainHandler,
} from '../modules/website/domains.js';
import { listPublishedPagesHandler } from '../modules/website/published-pages.js';
import {
  createFormHandler,
  deleteFormHandler,
  getFormHandler,
  listFormSubmissionsHandler,
  listFormsHandler,
  updateFormHandler,
} from '../modules/website/forms.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface BusinessRouteSpec {
  operation: string;
  method: HttpMethod;
  /** Path below /api/v1/businesses/{businessId}; '' is the business itself. */
  path: string;
  permission: Permission;
  /** Needs a sign-in within the last 10 minutes (requireRecentLogin). Required for business.owner. */
  recentLogin?: boolean;
  /** Also answers while the deletion of the business is scheduled (D36); every other route is 403 then. */
  whileLocked?: boolean;
  /** Accepts an Idempotency-Key (create and send requests; D15). */
  idempotent?: boolean;
  /** A valid body for the route, so isolation tests reach the membership check with real input. */
  sampleBody?: Readonly<Record<string, unknown>>;
}

export const BUSINESS_ROUTES = [
  { operation: 'getBusiness', method: 'GET', path: '', permission: 'business.read' },
  {
    operation: 'updateBusiness',
    method: 'PATCH',
    path: '',
    permission: 'business.settings',
    sampleBody: { name: 'Renamed' },
  },
  {
    operation: 'getBusinessDeletion',
    method: 'GET',
    path: '/deletion',
    permission: 'business.read',
    whileLocked: true,
  },
  {
    operation: 'scheduleBusinessDeletion',
    method: 'POST',
    path: '/deletion',
    permission: 'business.owner',
    recentLogin: true,
    idempotent: true,
    whileLocked: true,
  },
  {
    operation: 'cancelBusinessDeletion',
    method: 'POST',
    path: '/deletion/cancel',
    permission: 'business.owner',
    recentLogin: true,
    whileLocked: true,
  },
  { operation: 'listMembers', method: 'GET', path: '/members', permission: 'business.read' },
  {
    operation: 'updateMember',
    method: 'PATCH',
    path: '/members/:memberId',
    permission: 'members.manage',
    sampleBody: { role: 'viewer' },
  },
  {
    operation: 'removeMember',
    method: 'DELETE',
    path: '/members/:memberId',
    permission: 'members.manage',
  },
  {
    operation: 'createInvitation',
    method: 'POST',
    path: '/invitations',
    permission: 'members.manage',
    idempotent: true,
    sampleBody: { email: 'someone@example.com', role: 'viewer' },
  },
  {
    operation: 'listInvitations',
    method: 'GET',
    path: '/invitations',
    permission: 'business.read',
  },
  {
    operation: 'revokeInvitation',
    method: 'DELETE',
    path: '/invitations/:invitationId',
    permission: 'members.manage',
  },
  // Autonomy, approval limits and what needs an approval (week 6; V1 plan 9.7; D39).
  { operation: 'getAutonomy', method: 'GET', path: '/autonomy', permission: 'business.read' },
  {
    operation: 'updateAutonomy',
    method: 'PATCH',
    path: '/autonomy',
    permission: 'business.settings',
    sampleBody: { autonomyLevel: 'assist' },
  },
  // Around a new lead: instant reply limit, the team's reminder, quiet hours (week 8; D44).
  {
    operation: 'getLeadResponseSettings',
    method: 'GET',
    path: '/lead-response/settings',
    permission: 'business.read',
  },
  {
    operation: 'updateLeadResponseSettings',
    method: 'PATCH',
    path: '/lead-response/settings',
    permission: 'business.settings',
    sampleBody: { quietHours: false },
  },
  // AI (day 5; V1 plan 9.8): usage and estimates for every member, heavy-notice choices for those
  // who can create drafts, the AI test for Owner and Admin.
  { operation: 'getAiUsage', method: 'GET', path: '/ai/usage', permission: 'business.read' },
  {
    operation: 'estimateAi',
    method: 'POST',
    path: '/ai/estimate',
    permission: 'business.read',
    sampleBody: { task: 'content.website', units: 5 },
  },
  { operation: 'getAiPause', method: 'GET', path: '/ai/pause', permission: 'business.read' },
  {
    operation: 'updateAiPause',
    method: 'PUT',
    path: '/ai/pause',
    permission: 'ai.pause',
    sampleBody: { paused: false },
  },
  {
    operation: 'listAiReminders',
    method: 'GET',
    path: '/ai/reminders',
    permission: 'business.read',
  },
  {
    operation: 'muteAiReminder',
    method: 'PUT',
    path: '/ai/reminders/:task',
    permission: 'drafts.write',
  },
  {
    operation: 'unmuteAiReminder',
    method: 'DELETE',
    path: '/ai/reminders/:task',
    permission: 'drafts.write',
  },
  {
    operation: 'testAi',
    method: 'POST',
    path: '/ai/test',
    permission: 'business.settings',
    idempotent: true,
    sampleBody: {},
  },
  // Background jobs of this business (day 5).
  { operation: 'getJob', method: 'GET', path: '/jobs/:jobId', permission: 'business.read' },
  // Activity log (day 6): every member sees everything in the business (D2).
  { operation: 'listActivity', method: 'GET', path: '/activity', permission: 'business.read' },
  // Action gateway (day 6): the test actions; each action also checks its own permission.
  {
    operation: 'executeAction',
    method: 'POST',
    path: '/actions',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { type: 'test.broadcast', input: { recipients: 3 } },
  },
  // Approvals inbox (day 6; V1 plan 9.7): everyone sees it, Owner and Admin decide.
  { operation: 'listApprovals', method: 'GET', path: '/approvals', permission: 'business.read' },
  {
    operation: 'getApproval',
    method: 'GET',
    path: '/approvals/:approvalId',
    permission: 'business.read',
  },
  {
    operation: 'approveApproval',
    method: 'POST',
    path: '/approvals/:approvalId/approve',
    permission: 'approvals.decide',
    idempotent: true,
    sampleBody: {},
  },
  {
    operation: 'rejectApproval',
    method: 'POST',
    path: '/approvals/:approvalId/reject',
    permission: 'approvals.decide',
    idempotent: true,
    sampleBody: { note: 'Not now.' },
  },
  {
    operation: 'cancelApproval',
    method: 'POST',
    path: '/approvals/:approvalId/cancel',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {},
  },
  // Notifications (day 6): each member's own.
  {
    operation: 'listNotifications',
    method: 'GET',
    path: '/notifications',
    permission: 'business.read',
  },
  {
    operation: 'getUnreadNotificationCount',
    method: 'GET',
    path: '/notifications/unread-count',
    permission: 'business.read',
  },
  {
    operation: 'getNotificationPreferences',
    method: 'GET',
    path: '/notifications/preferences',
    permission: 'business.read',
  },
  {
    operation: 'updateNotificationPreferences',
    method: 'PATCH',
    path: '/notifications/preferences',
    permission: 'business.read',
    sampleBody: { email: { failures: true } },
  },
  {
    operation: 'markAllNotificationsRead',
    method: 'POST',
    path: '/notifications/read-all',
    permission: 'business.read',
  },
  {
    operation: 'markNotificationRead',
    method: 'POST',
    path: '/notifications/:notificationId/read',
    permission: 'business.read',
  },
  // Business Brain (day 8; D17): every member reads it; Owner, Admin and Editor change it.
  { operation: 'getBrain', method: 'GET', path: '/brain', permission: 'business.read' },
  {
    operation: 'updateBrain',
    method: 'PATCH',
    path: '/brain',
    permission: 'drafts.write',
    sampleBody: { fields: { 'profile.tagline': 'Care close to home' } },
  },
  {
    operation: 'getBrainCompleteness',
    method: 'GET',
    path: '/brain/completeness',
    permission: 'business.read',
  },
  {
    operation: 'acceptBrainDrafts',
    method: 'POST',
    path: '/brain/drafts/accept',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { all: true },
  },
  {
    operation: 'rejectBrainDrafts',
    method: 'POST',
    path: '/brain/drafts/reject',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { all: true },
  },
  // Write with AI (day 9; D17): `:fieldKey` names a Brain field, not a row.
  {
    operation: 'writeBrainField',
    method: 'POST',
    path: '/brain/fields/:fieldKey/write',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { instruction: 'shorter' },
  },
  {
    operation: 'listBrainServices',
    method: 'GET',
    path: '/brain/services',
    permission: 'business.read',
  },
  {
    operation: 'createBrainService',
    method: 'POST',
    path: '/brain/services',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { name: 'Home visit' },
  },
  {
    operation: 'updateBrainService',
    method: 'PATCH',
    path: '/brain/services/:serviceId',
    permission: 'drafts.write',
    sampleBody: { name: 'Clinic visit' },
  },
  {
    operation: 'deleteBrainService',
    method: 'DELETE',
    path: '/brain/services/:serviceId',
    permission: 'drafts.write',
  },
  {
    operation: 'restoreBrainService',
    method: 'POST',
    path: '/brain/services/:serviceId/restore',
    permission: 'drafts.write',
  },
  {
    operation: 'listBrainOffers',
    method: 'GET',
    path: '/brain/offers',
    permission: 'business.read',
  },
  {
    operation: 'createBrainOffer',
    method: 'POST',
    path: '/brain/offers',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { title: 'Diwali offer' },
  },
  {
    operation: 'updateBrainOffer',
    method: 'PATCH',
    path: '/brain/offers/:offerId',
    permission: 'drafts.write',
    sampleBody: { title: 'New year offer' },
  },
  {
    operation: 'deleteBrainOffer',
    method: 'DELETE',
    path: '/brain/offers/:offerId',
    permission: 'drafts.write',
  },
  {
    operation: 'restoreBrainOffer',
    method: 'POST',
    path: '/brain/offers/:offerId/restore',
    permission: 'drafts.write',
  },
  {
    operation: 'listBrainAudiences',
    method: 'GET',
    path: '/brain/audiences',
    permission: 'business.read',
  },
  {
    operation: 'createBrainAudience',
    method: 'POST',
    path: '/brain/audiences',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { name: 'Young parents' },
  },
  {
    operation: 'updateBrainAudience',
    method: 'PATCH',
    path: '/brain/audiences/:audienceId',
    permission: 'drafts.write',
    sampleBody: { name: 'New parents' },
  },
  {
    operation: 'deleteBrainAudience',
    method: 'DELETE',
    path: '/brain/audiences/:audienceId',
    permission: 'drafts.write',
  },
  {
    operation: 'restoreBrainAudience',
    method: 'POST',
    path: '/brain/audiences/:audienceId/restore',
    permission: 'drafts.write',
  },
  {
    operation: 'createBrainBrochure',
    method: 'POST',
    path: '/brain/brochures',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { fileName: 'brochure.pdf', contentType: 'application/pdf', sizeBytes: 1024 },
  },
  {
    operation: 'completeBrainBrochure',
    method: 'POST',
    path: '/brain/brochures/:brochureId/complete',
    permission: 'drafts.write',
  },
  {
    operation: 'getBrainBrochure',
    method: 'GET',
    path: '/brain/brochures/:brochureId',
    permission: 'business.read',
  },
  {
    operation: 'getBrainBrochureFoundItems',
    method: 'GET',
    path: '/brain/brochures/:brochureId/found-items',
    permission: 'business.read',
  },
  {
    operation: 'confirmBrainBrochure',
    method: 'POST',
    path: '/brain/brochures/:brochureId/confirm',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { items: [] },
  },
  {
    operation: 'deleteBrainBrochure',
    method: 'DELETE',
    path: '/brain/brochures/:brochureId',
    permission: 'drafts.write',
  },
  // Chat onboarding (day 10; D18): every member reads it; Owner, Admin and Editor answer.
  { operation: 'getOnboarding', method: 'GET', path: '/onboarding', permission: 'business.read' },
  {
    operation: 'answerOnboarding',
    method: 'POST',
    path: '/onboarding/answers',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { questionId: 'business_name', value: 'GrowSpark', given: 'typed' },
  },
  {
    operation: 'skipOnboarding',
    method: 'POST',
    path: '/onboarding/skip',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { questionId: 'city' },
  },
  {
    operation: 'backOnboarding',
    method: 'POST',
    path: '/onboarding/back',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { questionId: 'business_name' },
  },
  {
    operation: 'getOnboardingSuggestions',
    method: 'GET',
    path: '/onboarding/suggestions/:questionId',
    permission: 'drafts.write',
  },
  {
    operation: 'getOnboardingSuggestedChoice',
    method: 'GET',
    path: '/onboarding/suggested-choice/:questionId',
    permission: 'drafts.write',
  },
  {
    operation: 'writeOnboardingAnswer',
    method: 'POST',
    path: '/onboarding/answers/:questionId/write',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { draft: 'We fix teeth' },
  },
  {
    operation: 'finishOnboarding',
    method: 'POST',
    path: '/onboarding/finish',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {},
  },
  {
    operation: 'getOnboardingScan',
    method: 'GET',
    path: '/onboarding/scan',
    permission: 'business.read',
  },
  {
    operation: 'confirmOnboardingScan',
    method: 'POST',
    path: '/onboarding/scan/confirm',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { items: [] },
  },
  {
    operation: 'retryOnboardingScan',
    method: 'POST',
    path: '/onboarding/scan/retry',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {},
  },
  // The main dashboard (day 10: the empty dashboard).
  {
    operation: 'getDashboardSummary',
    method: 'GET',
    path: '/dashboard/summary',
    permission: 'business.read',
  },
  // Week 8 (D46): the main dashboard, from our own daily numbers.
  {
    operation: 'getMainDashboard',
    method: 'GET',
    path: '/dashboard',
    permission: 'business.read',
  },
  {
    operation: 'getDashboardActions',
    method: 'GET',
    path: '/dashboard/actions',
    permission: 'business.read',
  },
  {
    operation: 'explainDashboardNumber',
    method: 'POST',
    path: '/dashboard/explain',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { metric: 'leads', from: '2026-12-01', to: '2026-12-28' },
  },
  // Contacts (day 11; D19; V1 plan 9.1, 9.2). Fixed paths (tags, fields, duplicates) come before
  // `/contacts/:contactId`, so they are never read as a contact ID.
  { operation: 'listContacts', method: 'GET', path: '/contacts', permission: 'business.read' },
  {
    operation: 'createContact',
    method: 'POST',
    path: '/contacts',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { name: 'Asha', phone: '98400 11111' },
  },
  // Segments (Week 5; D35).
  {
    operation: 'listSegments',
    method: 'GET',
    path: '/contacts/segments',
    permission: 'business.read',
  },
  {
    operation: 'createSegment',
    method: 'POST',
    path: '/contacts/segments',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {
      name: 'Chennai',
      rules: { match: 'all', items: [{ field: 'city', op: 'is', values: ['Chennai'] }] },
    },
  },
  {
    operation: 'previewSegment',
    method: 'POST',
    path: '/contacts/segments/preview',
    permission: 'business.read',
    sampleBody: {
      rules: { match: 'all', items: [{ field: 'city', op: 'is', values: ['Chennai'] }] },
    },
  },
  {
    operation: 'getSegment',
    method: 'GET',
    path: '/contacts/segments/:segmentId',
    permission: 'business.read',
  },
  {
    operation: 'updateSegment',
    method: 'PATCH',
    path: '/contacts/segments/:segmentId',
    permission: 'drafts.write',
    sampleBody: { name: 'Renamed segment' },
  },
  {
    operation: 'deleteSegment',
    method: 'DELETE',
    path: '/contacts/segments/:segmentId',
    permission: 'drafts.write',
  },
  {
    operation: 'countSegment',
    method: 'GET',
    path: '/contacts/segments/:segmentId/count',
    permission: 'business.read',
  },
  {
    operation: 'listSegmentContacts',
    method: 'GET',
    path: '/contacts/segments/:segmentId/contacts',
    permission: 'business.read',
  },
  {
    operation: 'listContactTags',
    method: 'GET',
    path: '/contacts/tags',
    permission: 'business.read',
  },
  {
    operation: 'renameContactTag',
    method: 'PATCH',
    path: '/contacts/tags/:tagId',
    permission: 'business.settings',
    sampleBody: { name: 'Renamed tag' },
  },
  {
    operation: 'deleteContactTag',
    method: 'DELETE',
    path: '/contacts/tags/:tagId',
    permission: 'business.settings',
  },
  {
    operation: 'listContactFields',
    method: 'GET',
    path: '/contacts/fields',
    permission: 'business.read',
  },
  {
    operation: 'createContactField',
    method: 'POST',
    path: '/contacts/fields',
    permission: 'business.settings',
    idempotent: true,
    sampleBody: { label: 'Birthday', type: 'date' },
  },
  {
    operation: 'updateContactField',
    method: 'PATCH',
    path: '/contacts/fields/:fieldId',
    permission: 'business.settings',
    sampleBody: { label: 'Date of birth' },
  },
  {
    operation: 'archiveContactField',
    method: 'DELETE',
    path: '/contacts/fields/:fieldId',
    permission: 'business.settings',
  },
  {
    operation: 'listContactDuplicates',
    method: 'GET',
    path: '/contacts/duplicates',
    permission: 'business.read',
  },
  {
    operation: 'countContactDuplicates',
    method: 'GET',
    path: '/contacts/duplicates/count',
    permission: 'business.read',
  },
  {
    operation: 'dismissContactDuplicate',
    method: 'POST',
    path: '/contacts/duplicates/:duplicateId/dismiss',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {},
  },
  // Import and export (day 12; D19, D24). Before /contacts/:contactId.
  {
    operation: 'createContactImport',
    method: 'POST',
    path: '/contacts/imports',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { fileName: 'contacts.csv', contentType: 'text/csv', sizeBytes: 1024 },
  },
  {
    operation: 'listContactImports',
    method: 'GET',
    path: '/contacts/imports',
    permission: 'business.read',
  },
  {
    operation: 'getContactImport',
    method: 'GET',
    path: '/contacts/imports/:importId',
    permission: 'business.read',
  },
  {
    operation: 'completeContactImport',
    method: 'POST',
    path: '/contacts/imports/:importId/complete',
    permission: 'drafts.write',
    idempotent: true,
  },
  {
    operation: 'startContactImport',
    method: 'POST',
    path: '/contacts/imports/:importId/start',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {
      mapping: [{ column: 0, field: 'phone' }],
      consent: { whatsapp: { basis: 'unknown' }, email: { basis: 'unknown' } },
    },
  },
  {
    operation: 'cancelContactImport',
    method: 'POST',
    path: '/contacts/imports/:importId/cancel',
    permission: 'drafts.write',
    idempotent: true,
  },
  {
    operation: 'getContactImportErrorReportLink',
    method: 'POST',
    path: '/contacts/imports/:importId/error-report-link',
    permission: 'drafts.write',
  },
  {
    operation: 'createContactExport',
    method: 'POST',
    path: '/contacts/exports',
    permission: 'contacts.export',
    idempotent: true,
    sampleBody: { leadStatus: ['new', 'contacted'] },
  },
  {
    operation: 'listContactExports',
    method: 'GET',
    path: '/contacts/exports',
    permission: 'contacts.export',
  },
  {
    operation: 'getContactExport',
    method: 'GET',
    path: '/contacts/exports/:exportId',
    permission: 'contacts.export',
  },
  {
    operation: 'getContactExportLink',
    method: 'POST',
    path: '/contacts/exports/:exportId/link',
    permission: 'contacts.export',
  },
  {
    operation: 'getConsentAudit',
    method: 'GET',
    path: '/contacts/consent-audit',
    permission: 'contacts.export',
  },
  {
    operation: 'getContact',
    method: 'GET',
    path: '/contacts/:contactId',
    permission: 'business.read',
  },
  {
    operation: 'updateContact',
    method: 'PATCH',
    path: '/contacts/:contactId',
    permission: 'drafts.write',
    sampleBody: { city: 'Chennai' },
  },
  {
    operation: 'deleteContact',
    method: 'DELETE',
    path: '/contacts/:contactId',
    permission: 'contacts.delete',
  },
  {
    operation: 'restoreContact',
    method: 'POST',
    path: '/contacts/:contactId/restore',
    permission: 'contacts.delete',
    idempotent: true,
    sampleBody: {},
  },
  {
    operation: 'setContactLeadStatus',
    method: 'PUT',
    path: '/contacts/:contactId/lead-status',
    permission: 'drafts.write',
    sampleBody: { status: 'contacted' },
  },
  {
    operation: 'listContactTimeline',
    method: 'GET',
    path: '/contacts/:contactId/timeline',
    permission: 'business.read',
  },
  {
    operation: 'addContactNote',
    method: 'POST',
    path: '/contacts/:contactId/notes',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { text: 'Called, will visit on Monday.' },
  },
  {
    operation: 'listContactConsents',
    method: 'GET',
    path: '/contacts/:contactId/consents',
    permission: 'business.read',
  },
  {
    operation: 'recordContactConsent',
    method: 'POST',
    path: '/contacts/:contactId/consents',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { channel: 'whatsapp', status: 'granted', wording: 'Agreed on a call, 18 Dec.' },
  },
  {
    // "Export my data" (D37).
    operation: 'exportContactData',
    method: 'POST',
    path: '/contacts/:contactId/export',
    permission: 'contacts.export',
  },
  {
    operation: 'exportContactConsents',
    method: 'POST',
    path: '/contacts/:contactId/consents/export',
    permission: 'contacts.export',
  },
  {
    // "Delete my data": Owner + recent sign-in (CLAUDE.md rule 12 pattern; D19).
    operation: 'eraseContact',
    method: 'POST',
    path: '/contacts/:contactId/erase',
    permission: 'business.owner',
    recentLogin: true,
    idempotent: true,
    sampleBody: {},
  },
  {
    operation: 'createMediaUpload',
    method: 'POST',
    path: '/media/uploads',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { fileName: 'hero.png', contentType: 'image/png', sizeBytes: 1024 },
  },
  {
    operation: 'listMediaTags',
    method: 'GET',
    path: '/media/tags',
    permission: 'business.read',
  },
  {
    operation: 'listMediaFolders',
    method: 'GET',
    path: '/media/folders',
    permission: 'business.read',
  },
  {
    operation: 'createMediaFolder',
    method: 'POST',
    path: '/media/folders',
    permission: 'drafts.write',
    sampleBody: { name: 'Campaigns' },
  },
  {
    operation: 'listMedia',
    method: 'GET',
    path: '/media',
    permission: 'business.read',
  },
  {
    operation: 'completeMediaUpload',
    method: 'POST',
    path: '/media/:mediaId/complete',
    permission: 'drafts.write',
  },
  {
    operation: 'getMedia',
    method: 'GET',
    path: '/media/:mediaId',
    permission: 'business.read',
  },
  {
    operation: 'updateMedia',
    method: 'PATCH',
    path: '/media/:mediaId',
    permission: 'drafts.write',
    sampleBody: { altText: 'Hero banner' },
  },
  {
    operation: 'deleteMedia',
    method: 'DELETE',
    path: '/media/:mediaId',
    permission: 'media.delete',
  },
  // Website module, day 23 (Week 4 plan; contracts modules/website/sites.ts, pages.ts). Developer B.
  { operation: 'listSites', method: 'GET', path: '/sites', permission: 'business.read' },
  {
    operation: 'createSite',
    method: 'POST',
    path: '/sites',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { name: 'Main website' },
  },
  { operation: 'getSite', method: 'GET', path: '/sites/:siteId', permission: 'business.read' },
  {
    operation: 'updateSite',
    method: 'PATCH',
    path: '/sites/:siteId',
    permission: 'drafts.write',
    sampleBody: { draftVersion: 1, name: 'Renamed site' },
  },
  {
    operation: 'deleteSite',
    method: 'DELETE',
    path: '/sites/:siteId',
    permission: 'business.settings',
  },
  {
    operation: 'listSitePages',
    method: 'GET',
    path: '/sites/:siteId/pages',
    permission: 'business.read',
  },
  {
    operation: 'createSitePage',
    method: 'POST',
    path: '/sites/:siteId/pages',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { draftVersion: 1, title: 'About us', path: '/about' },
  },
  {
    operation: 'updateSiteNavigation',
    method: 'PUT',
    path: '/sites/:siteId/navigation',
    permission: 'drafts.write',
    sampleBody: { draftVersion: 1, pageIds: [] },
  },
  {
    operation: 'getSitePage',
    method: 'GET',
    path: '/sites/:siteId/pages/:pageId',
    permission: 'business.read',
  },
  {
    operation: 'updateSitePage',
    method: 'PATCH',
    path: '/sites/:siteId/pages/:pageId',
    permission: 'drafts.write',
    sampleBody: { draftVersion: 1, title: 'About' },
  },
  {
    operation: 'duplicateSitePage',
    method: 'POST',
    path: '/sites/:siteId/pages/:pageId/duplicate',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { draftVersion: 1, title: 'About (copy)', path: '/about-copy' },
  },
  {
    operation: 'deleteSitePage',
    method: 'DELETE',
    path: '/sites/:siteId/pages/:pageId',
    permission: 'drafts.write',
  },
  {
    operation: 'addPageSection',
    method: 'POST',
    path: '/sites/:siteId/pages/:pageId/sections',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { draftVersion: 1, content: { type: 'hero', version: 1, heading: 'Welcome' } },
  },
  {
    operation: 'reorderPageSections',
    method: 'PUT',
    path: '/sites/:siteId/pages/:pageId/sections/order',
    permission: 'drafts.write',
    sampleBody: { draftVersion: 1, sectionIds: [] },
  },
  {
    operation: 'updatePageSection',
    method: 'PATCH',
    path: '/sites/:siteId/pages/:pageId/sections/:sectionId',
    permission: 'drafts.write',
    sampleBody: { draftVersion: 1, hidden: true },
  },
  {
    operation: 'duplicatePageSection',
    method: 'POST',
    path: '/sites/:siteId/pages/:pageId/sections/:sectionId/duplicate',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { draftVersion: 1 },
  },
  {
    operation: 'deletePageSection',
    method: 'DELETE',
    path: '/sites/:siteId/pages/:pageId/sections/:sectionId',
    permission: 'drafts.write',
  },
  {
    operation: 'listSectionTemplates',
    method: 'GET',
    path: '/section-templates',
    permission: 'business.read',
  },
  {
    operation: 'createSectionTemplate',
    method: 'POST',
    path: '/section-templates',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { name: 'Our banner', content: { type: 'hero', version: 1, heading: 'Welcome' } },
  },
  {
    operation: 'deleteSectionTemplate',
    method: 'DELETE',
    path: '/section-templates/:templateId',
    permission: 'drafts.write',
  },
  // Website module, day 24: AI generation and Write with AI (contracts modules/website/publishing.ts). Developer B.
  {
    operation: 'generateSite',
    method: 'POST',
    path: '/sites/:siteId/generate',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { draftVersion: 1, confirmed: true },
  },
  {
    operation: 'getSiteGeneration',
    method: 'GET',
    path: '/sites/:siteId/generation',
    permission: 'business.read',
  },
  {
    operation: 'publishSite',
    method: 'POST',
    path: '/sites/:siteId/publish',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { draftVersion: 1 },
  },
  {
    operation: 'listSiteVersions',
    method: 'GET',
    path: '/sites/:siteId/versions',
    permission: 'business.read',
  },
  {
    operation: 'rollbackSite',
    method: 'POST',
    path: '/sites/:siteId/versions/:versionId/rollback',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {},
  },
  // Website module, day 26: a business's own domains (contracts modules/website/domains.ts; D38). Developer B.
  {
    operation: 'listSiteDomains',
    method: 'GET',
    path: '/sites/:siteId/domains',
    permission: 'business.read',
  },
  {
    operation: 'addSiteDomain',
    method: 'POST',
    path: '/sites/:siteId/domains',
    permission: 'business.settings',
    idempotent: true,
    sampleBody: { domain: 'www.example.com', mode: 'full_site' },
  },
  {
    operation: 'getSiteDomain',
    method: 'GET',
    path: '/sites/:siteId/domains/:domainId',
    permission: 'business.read',
  },
  {
    operation: 'updateSiteDomain',
    method: 'PATCH',
    path: '/sites/:siteId/domains/:domainId',
    permission: 'business.settings',
    sampleBody: { mode: 'subdomain' },
  },
  {
    operation: 'checkSiteDomain',
    method: 'POST',
    path: '/sites/:siteId/domains/:domainId/check',
    permission: 'drafts.write',
    sampleBody: {},
  },
  {
    operation: 'goLiveSiteDomain',
    method: 'POST',
    path: '/sites/:siteId/domains/:domainId/go-live',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {},
  },
  {
    operation: 'deleteSiteDomain',
    method: 'DELETE',
    path: '/sites/:siteId/domains/:domainId',
    permission: 'business.settings',
  },
  // Website module, day 27: the pages visitors can open now, for the ad wizard. Developer B.
  {
    operation: 'listPublishedPages',
    method: 'GET',
    path: '/published-pages',
    permission: 'business.read',
  },
  // Website module, day 27: forms of contact form sections (contracts modules/website/forms.ts). Developer B.
  { operation: 'listForms', method: 'GET', path: '/forms', permission: 'business.read' },
  {
    operation: 'createForm',
    method: 'POST',
    path: '/forms',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {
      name: 'Book a visit',
      fields: [
        { id: 'phone', label: 'Phone', type: 'phone', required: true, contactField: 'phone' },
      ],
      successMessage: 'Thank you. We will call you soon.',
    },
  },
  {
    operation: 'getForm',
    method: 'GET',
    path: '/forms/:websiteFormId',
    permission: 'business.read',
  },
  {
    operation: 'updateForm',
    method: 'PATCH',
    path: '/forms/:websiteFormId',
    permission: 'drafts.write',
    sampleBody: { version: 1, name: 'Book a check-up' },
  },
  {
    operation: 'deleteForm',
    method: 'DELETE',
    path: '/forms/:websiteFormId',
    permission: 'drafts.write',
  },
  {
    operation: 'listFormSubmissions',
    method: 'GET',
    path: '/forms/:websiteFormId/submissions',
    permission: 'business.read',
  },
  {
    operation: 'writePageSectionWithAi',
    method: 'POST',
    path: '/sites/:siteId/pages/:pageId/sections/:sectionId/write-with-ai',
    permission: 'drafts.write',
    sampleBody: { draftVersion: 1, instruction: 'Make it shorter' },
  },
  // Connect with Facebook (day 13; D23). Connected-account changes: Owner + recent sign-in.
  {
    operation: 'getMetaConnection',
    method: 'GET',
    path: '/connections/meta',
    permission: 'business.read',
  },
  {
    operation: 'startMetaConnection',
    method: 'POST',
    path: '/connections/meta/start',
    ...CONNECTED_ACCOUNT_CHANGE,
    sampleBody: {},
  },
  {
    operation: 'completeMetaConnection',
    method: 'POST',
    path: '/connections/meta/complete',
    ...CONNECTED_ACCOUNT_CHANGE,
    sampleBody: { code: 'AQBsampleCode', state: 'S'.repeat(43) },
  },
  {
    operation: 'disconnectMeta',
    method: 'DELETE',
    path: '/connections/meta',
    ...CONNECTED_ACCOUNT_CHANGE,
  },
  {
    operation: 'listMetaAssets',
    method: 'GET',
    path: '/connections/meta/assets',
    permission: 'business.read',
  },
  {
    operation: 'updateMetaAssetSelection',
    method: 'PUT',
    path: '/connections/meta/assets/selection',
    ...CONNECTED_ACCOUNT_CHANGE,
    sampleBody: { assetIds: [] },
  },
  {
    operation: 'refreshMetaAssets',
    method: 'POST',
    path: '/connections/meta/assets/refresh',
    permission: 'business.settings',
    sampleBody: {},
  },
  {
    operation: 'getMetaDefaults',
    method: 'GET',
    path: '/connections/meta/defaults',
    permission: 'business.read',
  },
  {
    operation: 'updateMetaDefaults',
    method: 'PUT',
    path: '/connections/meta/defaults',
    permission: 'business.settings',
    sampleBody: { adAccountId: null, pageId: null },
  },
  // The monthly spend limit of an ad account (day 18; V1 plan 9.7, D27): everyone sees it, Owner and
  // Admin set it. The gateway enforces it.
  {
    operation: 'getAdSpendLimit',
    method: 'GET',
    path: '/connections/meta/ad-accounts/:adAccountId/spend-limit',
    permission: 'business.read',
  },
  {
    operation: 'setAdSpendLimit',
    method: 'PUT',
    path: '/connections/meta/ad-accounts/:adAccountId/spend-limit',
    permission: 'business.settings',
    sampleBody: { limit: { amountMinor: 5_000_000, currency: 'INR' } },
  },
  // Lead forms, the Page lead subscription and the leads inbox (day 16; V1 plan 3.1 steps 4 and 6).
  // Turning a Page's leads on or off: Owner, Admin (the Page itself was chosen by the Owner).
  {
    operation: 'subscribeLeadWebhook',
    method: 'POST',
    path: '/connections/meta/pages/:assetId/lead-webhook',
    permission: 'business.settings',
    sampleBody: {},
  },
  {
    operation: 'unsubscribeLeadWebhook',
    method: 'DELETE',
    path: '/connections/meta/pages/:assetId/lead-webhook',
    permission: 'business.settings',
  },
  {
    operation: 'listLeadForms',
    method: 'GET',
    path: '/lead-forms',
    permission: 'business.read',
  },
  {
    operation: 'createLeadForm',
    method: 'POST',
    path: '/lead-forms',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {
      pageId: '00000000-0000-7000-8000-000000000000',
      name: 'Free consultation',
      questions: [{ type: 'full_name' }, { type: 'phone' }],
      privacyPolicy: { url: 'https://example.com/privacy' },
      thankYou: { title: 'Thank you' },
    },
  },
  {
    operation: 'refreshLeadForms',
    method: 'POST',
    path: '/lead-forms/refresh',
    permission: 'drafts.write',
    sampleBody: { pageId: '00000000-0000-7000-8000-000000000000' },
  },
  {
    operation: 'getLeadForm',
    method: 'GET',
    path: '/lead-forms/:formId',
    permission: 'business.read',
  },
  {
    operation: 'listLeads',
    method: 'GET',
    path: '/leads',
    permission: 'business.read',
  },
  {
    operation: 'getLead',
    method: 'GET',
    path: '/leads/:leadId',
    permission: 'business.read',
  },
  // The campaign wizard's drafts and the targeting search (day 17; V1 plan 3.1, D26). Drafts only:
  // nothing here creates anything on Meta.
  {
    operation: 'listCampaignDrafts',
    method: 'GET',
    path: '/campaign-drafts',
    permission: 'business.read',
  },
  {
    operation: 'createCampaignDraft',
    method: 'POST',
    path: '/campaign-drafts',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { name: 'Free check-up' },
  },
  {
    operation: 'getCampaignDraft',
    method: 'GET',
    path: '/campaign-drafts/:draftId',
    permission: 'business.read',
  },
  {
    operation: 'saveCampaignDraftStep',
    method: 'PATCH',
    path: '/campaign-drafts/:draftId/steps/:step',
    permission: 'drafts.write',
    sampleBody: { name: 'Free check-up', goal: 'leads' },
  },
  {
    operation: 'deleteCampaignDraft',
    method: 'DELETE',
    path: '/campaign-drafts/:draftId',
    permission: 'drafts.write',
  },
  {
    operation: 'searchTargetingLocations',
    method: 'GET',
    path: '/campaign-drafts/:draftId/targeting/locations',
    permission: 'drafts.write',
  },
  {
    operation: 'searchTargetingInterests',
    method: 'GET',
    path: '/campaign-drafts/:draftId/targeting/interests',
    permission: 'drafts.write',
  },
  {
    operation: 'listSavedAudiences',
    method: 'GET',
    path: '/campaign-drafts/:draftId/targeting/saved-audiences',
    permission: 'drafts.write',
  },
  {
    operation: 'getAudienceEstimate',
    method: 'GET',
    path: '/campaign-drafts/:draftId/audience-estimate',
    permission: 'drafts.write',
  },
  {
    operation: 'recheckCampaignDraft',
    method: 'POST',
    path: '/campaign-drafts/:draftId/checklist',
    permission: 'drafts.write',
  },
  // Day 22: the still pictures Facebook suggests for the draft's video (D32).
  {
    operation: 'listAdVideoThumbnails',
    method: 'GET',
    path: '/campaign-drafts/:draftId/video-thumbnails',
    permission: 'drafts.write',
  },
  // Day 18: the wizard's AI help (D28). Each call uses credits, so a repeat with the same key is replayed.
  {
    operation: 'writeAdCopy',
    method: 'POST',
    path: '/campaign-drafts/:draftId/ad-copy',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { language: 'en' },
  },
  {
    operation: 'suggestAudiences',
    method: 'POST',
    path: '/campaign-drafts/:draftId/audience-suggestions',
    permission: 'drafts.write',
    idempotent: true,
  },
  {
    operation: 'checkAdPolicy',
    method: 'POST',
    path: '/campaign-drafts/:draftId/policy-check',
    permission: 'drafts.write',
    idempotent: true,
  },
  // Day 19: publishing (D29). Submit, retry and delete go through the action gateway: an Editor's submit
  // waits in the Approvals inbox (V1 plan 9.7).
  {
    operation: 'submitCampaignDraft',
    method: 'POST',
    path: '/campaign-drafts/:draftId/submit',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { reason: 'Ready for the new season' },
  },
  {
    operation: 'listCampaigns',
    method: 'GET',
    path: '/campaigns',
    permission: 'business.read',
  },
  {
    operation: 'getCampaign',
    method: 'GET',
    path: '/campaigns/:campaignId',
    permission: 'business.read',
  },
  {
    operation: 'retryCampaign',
    method: 'POST',
    path: '/campaigns/:campaignId/retry',
    permission: 'drafts.write',
    idempotent: true,
  },
  {
    operation: 'deleteCreatedCampaign',
    method: 'POST',
    path: '/campaigns/:campaignId/delete-created',
    permission: 'drafts.write',
    idempotent: true,
  },
  {
    operation: 'recheckCampaignPayment',
    method: 'POST',
    path: '/campaigns/:campaignId/recheck-payment',
    permission: 'drafts.write',
  },
  // Day 20: after it is switched on (D30). A pause runs at once and never depends on the publish switches.
  {
    operation: 'pauseCampaign',
    method: 'POST',
    path: '/campaigns/:campaignId/pause',
    permission: 'drafts.write',
    idempotent: true,
  },
  {
    operation: 'resumeCampaign',
    method: 'POST',
    path: '/campaigns/:campaignId/resume',
    permission: 'drafts.write',
    idempotent: true,
  },
  {
    operation: 'updateCampaignBudget',
    method: 'PUT',
    path: '/campaigns/:campaignId/budget',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { budget: { amountMinor: 60_000, currency: 'INR' } },
  },
  {
    operation: 'pauseAllCampaigns',
    method: 'POST',
    path: '/campaigns/pause-all',
    permission: 'approvals.decide',
    idempotent: true,
    sampleBody: {},
  },
  // Day 21: the Meta Ads dashboard, from our own tables, and its AI explanations (D31).
  {
    operation: 'getMetaDashboard',
    method: 'GET',
    path: '/meta/dashboard',
    permission: 'business.read',
  },
  {
    operation: 'explainMetaMetric',
    method: 'POST',
    path: '/meta/dashboard/explain',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { metric: 'costPerLead', from: '2026-12-01', to: '2026-12-28' },
  },
  // Scheduled-task registry (day 15; V1 plan 3.7, Module 6): everyone sees it; Owner, Admin and
  // Editor change it. A task that needs approval keeps its approval rules (V1 plan 9.7).
  {
    operation: 'listScheduledTasks',
    method: 'GET',
    path: '/scheduled-tasks',
    permission: 'business.read',
  },
  {
    operation: 'getScheduledTask',
    method: 'GET',
    path: '/scheduled-tasks/:taskId',
    permission: 'business.read',
  },
  {
    operation: 'pauseScheduledTask',
    method: 'POST',
    path: '/scheduled-tasks/:taskId/pause',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {},
  },
  {
    operation: 'resumeScheduledTask',
    method: 'POST',
    path: '/scheduled-tasks/:taskId/resume',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {},
  },
  {
    operation: 'rescheduleScheduledTask',
    method: 'POST',
    path: '/scheduled-tasks/:taskId/reschedule',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: { runAt: '2099-01-01T09:00:00.000Z' },
  },
  {
    operation: 'cancelScheduledTask',
    method: 'POST',
    path: '/scheduled-tasks/:taskId/cancel',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {},
  },
  {
    operation: 'runScheduledTaskNow',
    method: 'POST',
    path: '/scheduled-tasks/:taskId/run-now',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {},
  },
  {
    operation: 'retryScheduledTask',
    method: 'POST',
    path: '/scheduled-tasks/:taskId/retry',
    permission: 'drafts.write',
    idempotent: true,
    sampleBody: {},
  },
] as const satisfies readonly BusinessRouteSpec[];

/** Rule 12: every Owner-only route also needs a recent sign-in. Throws on a misdeclared route. */
export function assertRouteSpecs(routes: readonly BusinessRouteSpec[]): void {
  for (const route of routes) {
    if (route.permission === 'business.owner' && route.recentLogin !== true) {
      throw new Error(
        `Route ${route.operation} needs business.owner, so it must also set recentLogin: true (CLAUDE.md rule 12).`,
      );
    }
  }
}

export type BusinessOperation = (typeof BUSINESS_ROUTES)[number]['operation'];

// Handlers receive route params as strings; Express's default param typing is enough here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- handler param types differ per route
type AnyHandler = RequestHandler<any>;

function handlersFor(deps: RouteDependencies): Record<BusinessOperation, AnyHandler[]> {
  const brainItems = brainItemHandlers(deps);
  const deletion = businessDeletionHandlers(deps);
  const tasks = scheduledTaskHandlers(deps);
  const leads = leadFormHandlers(deps);
  const segments = createSegmentHandlers({ now: deps.now });
  const metaLeadFormsLimit = rateLimit(deps.rateLimits, RATE_LIMITS.metaLeadForms);
  const drafts = campaignDraftHandlers(deps);
  const campaigns = campaignHandlers(deps);
  const mainDashboard = mainDashboardHandlers(deps);
  const metaDashboard = metaDashboardHandlers(deps);
  const publishLimit = rateLimit(deps.rateLimits, RATE_LIMITS.campaignPublish);
  // Its own: many retries must never use up the pauses.
  const pauseLimit = rateLimit(deps.rateLimits, RATE_LIMITS.campaignPause);
  const targetingLimit = rateLimit(deps.rateLimits, RATE_LIMITS.metaTargeting);
  const contactFilesLimit = rateLimit(deps.rateLimits, RATE_LIMITS.contactFiles);
  return {
    getBusiness: [getBusinessHandler],
    updateBusiness: [updateBusinessHandler],
    getBusinessDeletion: [deletion.get],
    scheduleBusinessDeletion: [deletion.schedule],
    cancelBusinessDeletion: [deletion.cancel],
    listMembers: [listMembersHandler],
    updateMember: [updateMemberHandler(deps)],
    removeMember: [removeMemberHandler(deps)],
    createInvitation: [
      rateLimit(deps.rateLimits, RATE_LIMITS.invitationCreate),
      createInvitationHandler(deps),
    ],
    listInvitations: [listInvitationsHandler(deps)],
    revokeInvitation: [revokeInvitationHandler(deps)],
    getAutonomy: [getAutonomyHandler(deps)],
    updateAutonomy: [updateAutonomyHandler(deps)],
    getLeadResponseSettings: [getLeadResponseSettingsHandler],
    updateLeadResponseSettings: [updateLeadResponseSettingsHandler],
    getAiUsage: [getAiUsageHandler(deps)],
    estimateAi: [estimateAiHandler(deps)],
    listAiReminders: [listAiRemindersHandler(deps)],
    muteAiReminder: [muteAiReminderHandler(deps)],
    unmuteAiReminder: [unmuteAiReminderHandler(deps)],
    testAi: [aiTestHandler(deps)],
    getJob: [getJobHandler(deps)],
    listActivity: [listActivityHandler],
    executeAction: [executeActionHandler(deps)],
    listApprovals: [listApprovalsHandler(deps)],
    getApproval: [getApprovalHandler(deps)],
    approveApproval: [approveHandler(deps)],
    rejectApproval: [rejectHandler(deps)],
    cancelApproval: [cancelApprovalHandler(deps)],
    listNotifications: [listNotificationsHandler(deps)],
    getUnreadNotificationCount: [unreadCountHandler(deps)],
    getNotificationPreferences: [getNotificationPreferencesHandler],
    updateNotificationPreferences: [updateNotificationPreferencesHandler],
    getAiPause: [getAiPauseHandler(deps)],
    updateAiPause: [updateAiPauseHandler(deps)],
    markAllNotificationsRead: [markAllNotificationsReadHandler(deps)],
    markNotificationRead: [markNotificationReadHandler(deps)],
    getBrain: [getBrainHandler],
    updateBrain: [updateBrainHandler(deps)],
    getBrainCompleteness: [getBrainCompletenessHandler],
    acceptBrainDrafts: [acceptBrainDraftsHandler(deps)],
    rejectBrainDrafts: [rejectBrainDraftsHandler(deps)],
    writeBrainField: [writeBrainFieldHandler(deps)],
    listBrainServices: [brainItems.service.list],
    createBrainService: [brainItems.service.create],
    updateBrainService: [brainItems.service.update],
    deleteBrainService: [brainItems.service.remove],
    restoreBrainService: [brainItems.service.restore],
    listBrainOffers: [brainItems.offer.list],
    createBrainOffer: [brainItems.offer.create],
    updateBrainOffer: [brainItems.offer.update],
    deleteBrainOffer: [brainItems.offer.remove],
    restoreBrainOffer: [brainItems.offer.restore],
    listBrainAudiences: [brainItems.audience.list],
    createBrainAudience: [brainItems.audience.create],
    updateBrainAudience: [brainItems.audience.update],
    deleteBrainAudience: [brainItems.audience.remove],
    restoreBrainAudience: [brainItems.audience.restore],
    createBrainBrochure: [createBrochureHandler(deps)],
    completeBrainBrochure: [completeBrochureHandler(deps)],
    getBrainBrochure: [getBrochureHandler],
    getBrainBrochureFoundItems: [getBrochureFoundItemsHandler],
    confirmBrainBrochure: [confirmBrochureHandler(deps)],
    deleteBrainBrochure: [deleteBrochureHandler(deps)],
    getOnboarding: [getOnboardingHandler],
    answerOnboarding: [answerOnboardingHandler(deps)],
    skipOnboarding: [skipOnboardingHandler()],
    backOnboarding: [backOnboardingHandler()],
    getOnboardingSuggestions: [onboardingSuggestionsHandler(deps)],
    getOnboardingSuggestedChoice: [onboardingSuggestedChoiceHandler(deps)],
    writeOnboardingAnswer: [writeOnboardingAnswerHandler(deps)],
    finishOnboarding: [finishOnboardingHandler(deps)],
    getOnboardingScan: [getOnboardingScanHandler],
    confirmOnboardingScan: [confirmOnboardingScanHandler(deps)],
    retryOnboardingScan: [retryOnboardingScanHandler()],
    getDashboardSummary: [dashboardSummaryHandler(deps)],
    getMainDashboard: [mainDashboard.read],
    getDashboardActions: [mainDashboard.actions],
    explainDashboardNumber: [mainDashboard.explain],
    listContacts: [listContactsHandler],
    createContact: [createContactHandler(deps)],
    listSegments: [segments.list],
    createSegment: [segments.create],
    previewSegment: [segments.preview],
    getSegment: [segments.get],
    updateSegment: [segments.update],
    deleteSegment: [segments.remove],
    countSegment: [segments.count],
    listSegmentContacts: [segments.contacts],
    listContactTags: [listContactTagsHandler],
    renameContactTag: [renameContactTagHandler],
    deleteContactTag: [deleteContactTagHandler],
    listContactFields: [listCustomFieldsHandler],
    createContactField: [createCustomFieldHandler],
    updateContactField: [updateCustomFieldHandler],
    archiveContactField: [archiveCustomFieldHandler],
    listContactDuplicates: [listDuplicatesHandler],
    countContactDuplicates: [countDuplicatesHandler],
    dismissContactDuplicate: [dismissDuplicateHandler(deps)],
    createContactImport: [contactFilesLimit, createContactImportHandler(deps)],
    listContactImports: [listContactImportsHandler],
    getContactImport: [getContactImportHandler],
    completeContactImport: [completeContactImportHandler(deps)],
    startContactImport: [startContactImportHandler(deps)],
    cancelContactImport: [cancelContactImportHandler(deps)],
    getContactImportErrorReportLink: [contactImportErrorReportLinkHandler(deps)],
    createContactExport: [contactFilesLimit, createContactExportHandler(deps)],
    listContactExports: [listContactExportsHandler],
    getContactExport: [getContactExportHandler],
    getContactExportLink: [contactExportLinkHandler(deps)],
    getConsentAudit: [consentAuditHandler(deps)],
    exportContactData: [contactFilesLimit, contactFileHandler(deps, 'data')],
    exportContactConsents: [contactFilesLimit, contactFileHandler(deps, 'consent')],
    getContact: [getContactHandler],
    updateContact: [updateContactHandler()],
    deleteContact: [deleteContactHandler(deps)],
    restoreContact: [restoreContactHandler(deps)],
    setContactLeadStatus: [setLeadStatusHandler(deps)],
    listContactTimeline: [listTimelineHandler],
    addContactNote: [addNoteHandler()],
    listContactConsents: [listConsentsHandler],
    recordContactConsent: [recordConsentHandler()],
    eraseContact: [eraseContactHandler(deps)],
    createMediaUpload: [createMediaUploadHandler(deps)],
    listMediaTags: [listMediaTagsHandler],
    listMediaFolders: [listMediaFoldersHandler],
    createMediaFolder: [createMediaFolderHandler],
    listMedia: [listMediaHandler(deps)],
    completeMediaUpload: [completeMediaUploadHandler(deps)],
    getMedia: [getMediaHandler(deps)],
    updateMedia: [updateMediaHandler(deps)],
    deleteMedia: [deleteMediaHandler(deps)],
    listSites: [listSitesHandler],
    createSite: [createSiteHandler],
    getSite: [getSiteHandler],
    updateSite: [updateSiteHandler],
    deleteSite: [deleteSiteHandler],
    listSitePages: [listPagesHandler],
    createSitePage: [createPageHandler],
    updateSiteNavigation: [updateNavigationHandler],
    getSitePage: [getPageHandler],
    updateSitePage: [updatePageHandler],
    duplicateSitePage: [duplicatePageHandler],
    deleteSitePage: [deletePageHandler],
    addPageSection: [addSectionHandler],
    reorderPageSections: [reorderSectionsHandler],
    updatePageSection: [updateSectionHandler],
    duplicatePageSection: [duplicateSectionHandler],
    deletePageSection: [deleteSectionHandler],
    listSectionTemplates: [listSectionTemplatesHandler],
    createSectionTemplate: [createSectionTemplateHandler],
    deleteSectionTemplate: [deleteSectionTemplateHandler],
    generateSite: [generateSiteHandler(deps)],
    getSiteGeneration: [getGenerationHandler],
    writePageSectionWithAi: [writeSectionWithAiHandler(deps)],
    publishSite: [publishSiteHandler(deps)],
    listSiteVersions: [listVersionsHandler],
    rollbackSite: [rollbackSiteHandler(deps)],
    listSiteDomains: [listDomainsHandler],
    addSiteDomain: [addDomainHandler(deps)],
    getSiteDomain: [getDomainHandler],
    updateSiteDomain: [updateDomainHandler(deps)],
    checkSiteDomain: [checkDomainHandler(deps)],
    goLiveSiteDomain: [goLiveDomainHandler(deps)],
    deleteSiteDomain: [deleteDomainHandler(deps)],
    listPublishedPages: [listPublishedPagesHandler],
    listForms: [listFormsHandler],
    createForm: [createFormHandler],
    getForm: [getFormHandler],
    updateForm: [updateFormHandler],
    deleteForm: [deleteFormHandler],
    listFormSubmissions: [listFormSubmissionsHandler],
    getMetaConnection: [getMetaConnectionHandler(deps)],
    startMetaConnection: [
      rateLimit(deps.rateLimits, RATE_LIMITS.metaConnect),
      startMetaConnectionHandler(deps),
    ],
    completeMetaConnection: [
      rateLimit(deps.rateLimits, RATE_LIMITS.metaConnect),
      completeMetaConnectionHandler(deps),
    ],
    disconnectMeta: [disconnectMetaHandler(deps)],
    listMetaAssets: [listMetaAssetsHandler(deps)],
    updateMetaAssetSelection: [updateMetaAssetSelectionHandler(deps)],
    refreshMetaAssets: [
      rateLimit(deps.rateLimits, RATE_LIMITS.metaRefresh),
      refreshMetaAssetsHandler(deps),
    ],
    getMetaDefaults: [getMetaDefaultsHandler(deps)],
    updateMetaDefaults: [updateMetaDefaultsHandler(deps)],
    getAdSpendLimit: [getAdSpendLimitHandler(deps)],
    setAdSpendLimit: [setAdSpendLimitHandler(deps)],
    subscribeLeadWebhook: [metaLeadFormsLimit, leads.subscribePage],
    unsubscribeLeadWebhook: [leads.unsubscribePage],
    listLeadForms: [leads.listForms],
    createLeadForm: [metaLeadFormsLimit, leads.createForm],
    refreshLeadForms: [metaLeadFormsLimit, leads.refreshForms],
    getLeadForm: [leads.getForm],
    listLeads: [leads.listLeads],
    getLead: [leads.getLead],
    listCampaignDrafts: [drafts.list],
    createCampaignDraft: [drafts.create],
    getCampaignDraft: [drafts.get],
    saveCampaignDraftStep: [
      rateLimit(deps.rateLimits, RATE_LIMITS.campaignDraftSave),
      drafts.saveStep,
    ],
    deleteCampaignDraft: [drafts.remove],
    searchTargetingLocations: [targetingLimit, drafts.searchLocations],
    searchTargetingInterests: [targetingLimit, drafts.searchInterests],
    listSavedAudiences: [targetingLimit, drafts.savedAudiences],
    getAudienceEstimate: [targetingLimit, drafts.estimate],
    // As a save: it opens the landing page (the safe fetcher, day 9).
    recheckCampaignDraft: [
      rateLimit(deps.rateLimits, RATE_LIMITS.campaignDraftSave),
      drafts.recheck,
    ],
    listAdVideoThumbnails: [targetingLimit, drafts.videoThumbnails],
    // The AI layer has its own limit per person (day 5).
    writeAdCopy: [drafts.writeAdCopy],
    suggestAudiences: [targetingLimit, drafts.suggestAudiences],
    checkAdPolicy: [drafts.checkPolicy],
    submitCampaignDraft: [publishLimit, campaigns.submit],
    listCampaigns: [campaigns.list],
    getCampaign: [campaigns.get],
    retryCampaign: [publishLimit, campaigns.retry],
    deleteCreatedCampaign: [publishLimit, campaigns.deleteCreated],
    recheckCampaignPayment: [publishLimit, campaigns.recheckPayment],
    pauseCampaign: [pauseLimit, campaigns.pause],
    resumeCampaign: [publishLimit, campaigns.resume],
    updateCampaignBudget: [publishLimit, campaigns.setBudget],
    pauseAllCampaigns: [pauseLimit, campaigns.pauseAll],
    getMetaDashboard: [metaDashboard.read],
    explainMetaMetric: [metaDashboard.explain],
    listScheduledTasks: [tasks.list],
    getScheduledTask: [tasks.get],
    pauseScheduledTask: [tasks.pause],
    resumeScheduledTask: [tasks.resume],
    rescheduleScheduledTask: [tasks.reschedule],
    cancelScheduledTask: [tasks.cancel],
    runScheduledTaskNow: [tasks.runNow],
    retryScheduledTask: [tasks.retry],
  };
}

/** Router for /api/v1/businesses. */
export function businessesRouter(deps: RouteDependencies): Router {
  const router = Router();
  router.use(...signedIn(deps));
  router.post(
    '/',
    rateLimit(deps.rateLimits, RATE_LIMITS.businessCreate),
    userIdempotency(deps.userIdempotency, deps.now, deps.logger),
    createBusinessHandler(deps),
  );

  const scoped = Router({ mergeParams: true });
  const handlers = handlersFor(deps);
  const routes: readonly BusinessRouteSpec[] = BUSINESS_ROUTES;
  assertRouteSpecs(routes);
  for (const route of routes) {
    const chain = [
      ...(route.whileLocked === true ? [] : [refuseWhileLocked]),
      requirePermission(route.permission),
      ...(route.recentLogin === true ? [requireRecentLogin()] : []),
      ...(route.idempotent === true ? [businessIdempotency(deps.now, deps.logger)] : []),
      ...handlers[route.operation as BusinessOperation],
    ];
    const path = route.path === '' ? '/' : route.path;
    switch (route.method) {
      case 'GET':
        scoped.get(path, ...chain);
        break;
      case 'POST':
        scoped.post(path, ...chain);
        break;
      case 'PUT':
        scoped.put(path, ...chain);
        break;
      case 'PATCH':
        scoped.patch(path, ...chain);
        break;
      case 'DELETE':
        scoped.delete(path, ...chain);
        break;
    }
  }
  router.use('/:businessId', requireBusiness(deps.database), scoped);
  return router;
}
