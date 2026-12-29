/**
 * The action gateway's routes (Week 1 plan day 6; contracts shared/actions.ts, approvals.ts,
 * notifications.ts). The gateway, approvals and notifications services live in packages/gateway;
 * these handlers only parse input and shape responses (CLAUDE.md rule 10).
 *
 * POST …/actions                                drafts.write (the action checks its own permission)
 * GET  …/approvals, …/approvals/{approvalId}    any member
 * POST …/approvals/{approvalId}/approve|reject  approvals.decide (Owner, Admin)
 * POST …/approvals/{approvalId}/cancel          drafts.write (the requester, or Owner/Admin)
 * GET  …/notifications, …/notifications/unread-count, POST …/{notificationId}/read, …/read-all,
 * GET, PATCH …/notifications/preferences
 *                                               any member, their own notifications only
 */
import {
  actionResultSchema,
  approvalListSchema,
  approvalSchema,
  approveRequestSchema,
  executeActionRequestSchema,
  listApprovalsQuerySchema,
  listNotificationsQuerySchema,
  notificationListSchema,
  notificationPreferencesSchema,
  rejectRequestSchema,
  unreadCountSchema,
  updateNotificationPreferencesRequestSchema,
} from '@marketing-os/contracts';
import { getNotificationPreferences, updateNotificationPreferences } from '@marketing-os/gateway';
import type { RequestHandler } from 'express';
import { parseInput, sendJson, sendNoContent } from '../http.js';
import type { RouteDependencies } from './deps.js';

type ApprovalParams = { approvalId: string };
type NotificationParams = { notificationId: string };

export function executeActionHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const body = parseInput(executeActionRequestSchema, req.body);
    const result = await deps.gateway.execute({
      type: body.type,
      input: body.input,
      reason: body.reason ?? null,
    });
    if (result.outcome === 'queued') {
      sendJson(res, actionResultSchema, result, 202);
      return;
    }
    const approval = await deps.approvals.get(result.approvalId);
    sendJson(
      res,
      actionResultSchema,
      {
        outcome: 'pending_approval',
        approval,
        ...(result.recipients === undefined ? {} : { recipients: result.recipients }),
      },
      202,
    );
  };
}

export function listApprovalsHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const query = parseInput(listApprovalsQuerySchema, req.query);
    sendJson(
      res,
      approvalListSchema,
      await deps.approvals.list({
        limit: query.limit,
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      }),
    );
  };
}

export function getApprovalHandler(deps: RouteDependencies): RequestHandler<ApprovalParams> {
  return async (req, res) => {
    sendJson(res, approvalSchema, await deps.approvals.get(req.params.approvalId));
  };
}

export function approveHandler(deps: RouteDependencies): RequestHandler<ApprovalParams> {
  return async (req, res) => {
    const body = parseInput(approveRequestSchema, req.body ?? {});
    sendJson(res, approvalSchema, await deps.approvals.approve(req.params.approvalId, body.note));
  };
}

export function rejectHandler(deps: RouteDependencies): RequestHandler<ApprovalParams> {
  return async (req, res) => {
    const body = parseInput(rejectRequestSchema, req.body);
    sendJson(res, approvalSchema, await deps.approvals.reject(req.params.approvalId, body.note));
  };
}

export function cancelApprovalHandler(deps: RouteDependencies): RequestHandler<ApprovalParams> {
  return async (req, res) => {
    sendJson(res, approvalSchema, await deps.approvals.cancel(req.params.approvalId));
  };
}

export function listNotificationsHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const query = parseInput(listNotificationsQuerySchema, req.query);
    sendJson(
      res,
      notificationListSchema,
      await deps.notifications.list({
        limit: query.limit,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        ...(query.unread === undefined ? {} : { unread: query.unread }),
      }),
    );
  };
}

export function unreadCountHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    sendJson(res, unreadCountSchema, { count: await deps.notifications.unreadCount() });
  };
}

export function markNotificationReadHandler(
  deps: RouteDependencies,
): RequestHandler<NotificationParams> {
  return async (req, res) => {
    await deps.notifications.markRead(req.params.notificationId);
    sendNoContent(res);
  };
}

export function markAllNotificationsReadHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    await deps.notifications.markAllRead();
    sendNoContent(res);
  };
}

export const getNotificationPreferencesHandler: RequestHandler = async (_req, res) => {
  sendJson(res, notificationPreferencesSchema, await getNotificationPreferences());
};

export const updateNotificationPreferencesHandler: RequestHandler = async (req, res) => {
  const input = parseInput(updateNotificationPreferencesRequestSchema, req.body);
  sendJson(res, notificationPreferencesSchema, await updateNotificationPreferences(input));
};
