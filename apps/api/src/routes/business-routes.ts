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
import { authenticate } from '../auth/authenticate.js';
import { RATE_LIMITS, rateLimit } from '../auth/rate-limit.js';
import { requireBusiness } from '../auth/require-business.js';
import { requirePermission } from '../auth/require-permission.js';
import { requireRecentLogin } from '../auth/require-recent-login.js';
import { businessIdempotency, userIdempotency } from '../middleware/idempotency.js';
import { listActivityHandler } from './activity.js';
import {
  aiTestHandler,
  estimateAiHandler,
  getAiUsageHandler,
  listAiRemindersHandler,
  muteAiReminderHandler,
  unmuteAiReminderHandler,
} from './ai.js';
import {
  approveHandler,
  cancelApprovalHandler,
  executeActionHandler,
  getApprovalHandler,
  listApprovalsHandler,
  listNotificationsHandler,
  markAllNotificationsReadHandler,
  markNotificationReadHandler,
  rejectHandler,
  unreadCountHandler,
} from './approvals.js';
import { createBusinessHandler, getBusinessHandler, updateBusinessHandler } from './businesses.js';
import type { RouteDependencies } from './deps.js';
import {
  createInvitationHandler,
  listInvitationsHandler,
  revokeInvitationHandler,
} from './invitations.js';
import { getJobHandler } from './jobs.js';
import { listMembersHandler, removeMemberHandler, updateMemberHandler } from './members.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface BusinessRouteSpec {
  operation: string;
  method: HttpMethod;
  /** Path below /api/v1/businesses/{businessId}; '' is the business itself. */
  path: string;
  permission: Permission;
  /** Needs a sign-in within the last 10 minutes (requireRecentLogin). Required for business.owner. */
  recentLogin?: boolean;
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
  return {
    getBusiness: [getBusinessHandler],
    updateBusiness: [updateBusinessHandler],
    listMembers: [listMembersHandler],
    updateMember: [updateMemberHandler(deps)],
    removeMember: [removeMemberHandler(deps)],
    createInvitation: [
      rateLimit(deps.rateLimits, RATE_LIMITS.invitationCreate),
      createInvitationHandler(deps),
    ],
    listInvitations: [listInvitationsHandler(deps)],
    revokeInvitation: [revokeInvitationHandler(deps)],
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
    markAllNotificationsRead: [markAllNotificationsReadHandler(deps)],
    markNotificationRead: [markNotificationReadHandler(deps)],
  };
}

/** Router for /api/v1/businesses. */
export function businessesRouter(deps: RouteDependencies): Router {
  const router = Router();
  router.use(authenticate(deps));
  router.post(
    '/',
    userIdempotency(deps.userIdempotency, deps.now, deps.logger),
    createBusinessHandler(deps),
  );

  const scoped = Router({ mergeParams: true });
  const handlers = handlersFor(deps);
  const routes: readonly BusinessRouteSpec[] = BUSINESS_ROUTES;
  assertRouteSpecs(routes);
  for (const route of routes) {
    const chain = [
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
