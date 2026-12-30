/**
 * Notifications (Week 1 plan day 6; contracts shared/notifications.ts): written here, read through
 * the notifications service at the bottom.
 *
 * - notifyRoles / notifyUsers write one notification per active member, in the caller's transaction
 *   when one is passed. A `dedupeKey` makes it once per member (e.g. one 80% warning per month).
 * - Links are paths inside the web app (`/b/{businessId}/…`); a CHECK refuses anything else.
 * - createNotifications(): the API's list, unread count and mark read, for the signed-in member only.
 */
import {
  BLOG_PLAN_APPROVE_ACTION,
  EMAIL_BROADCAST_ACTION,
  SOCIAL_PLAN_APPROVE_ACTION,
  WHATSAPP_BROADCAST_ACTION,
  type NOTIFICATION_TYPES,
  type Role,
} from '@marketing-os/contracts';
import { getContext, NotFoundError } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';

export type NotificationWriter = Pick<TenantTransaction, 'membership' | 'notification'>;

export interface NewNotification {
  type: string;
  title: string;
  body: string;
  /** A path below the business, e.g. `/approvals?approvalId=…`; null for none. */
  path: string | null;
  entity: { type: string; id: string } | null;
  dedupeKey?: string;
}

/** Owners and Admins: who approves and who looks after limits and settings (D2). */
export const APPROVER_ROLES: readonly Role[] = ['owner', 'admin'];

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
const isBroadcast = (actionType: string) =>
  actionType === WHATSAPP_BROADCAST_ACTION || actionType === EMAIL_BROADCAST_ACTION;
const isPlan = (actionType: string) =>
  actionType === SOCIAL_PLAN_APPROVE_ACTION || actionType === BLOG_PLAN_APPROVE_ACTION;

/** Broadcasts and plans have types of their own (D41), so the bell can show them as what they are. */
export const requestedType = (actionType: string): NotificationType =>
  isBroadcast(actionType) ? 'broadcast.waiting' : 'approval.requested';
export const approvedType = (actionType: string): NotificationType =>
  isBroadcast(actionType)
    ? 'broadcast.approved'
    : isPlan(actionType)
      ? 'plan.approved'
      : 'approval.decided';

export function appPath(businessId: string, path: string): string {
  return `/b/${businessId}${path}`;
}

async function write(
  writer: NotificationWriter,
  membershipIds: readonly string[],
  notification: NewNotification,
): Promise<number> {
  if (membershipIds.length === 0) return 0;
  const businessId = getContext().requireBusinessId();
  const result = await writer.notification.createMany({
    data: membershipIds.map((membershipId) => ({
      businessId,
      membershipId,
      type: notification.type,
      title: notification.title.slice(0, 200),
      body: notification.body.slice(0, 1000),
      link: notification.path === null ? null : appPath(businessId, notification.path),
      entityType: notification.entity?.type ?? null,
      entityId: notification.entity?.id ?? null,
      dedupeKey: notification.dedupeKey ?? null,
    })),
    skipDuplicates: true,
  });
  return result.count;
}

/** Notifies every active member with one of `roles`. Returns how many notifications were new. */
export async function notifyRoles(
  roles: readonly Role[],
  notification: NewNotification,
  writer: NotificationWriter = getContext().db,
): Promise<number> {
  const members = await writer.membership.findMany({
    where: { status: 'active', role: { in: [...roles] } },
    select: { id: true },
  });
  return write(
    writer,
    members.map((m) => m.id),
    notification,
  );
}

/** Notifies these users, if they are active members of the business. */
export async function notifyUsers(
  userIds: readonly string[],
  notification: NewNotification,
  writer: NotificationWriter = getContext().db,
): Promise<number> {
  if (userIds.length === 0) return 0;
  const members = await writer.membership.findMany({
    where: { status: 'active', userId: { in: [...userIds] } },
    select: { id: true },
  });
  return write(
    writer,
    members.map((m) => m.id),
    notification,
  );
}

// ---- Reading (API) -------------------------------------------------------------------------------

export interface NotificationView {
  id: string;
  type: string;
  title: string;
  body: string;
  link: string | null;
  entity: { type: string; id: string } | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationsService {
  list(query: {
    cursor?: string;
    limit: number;
    unread?: boolean;
    /** Leaves these types out. */
    exceptTypes?: readonly string[];
  }): Promise<{
    data: NotificationView[];
    nextCursor: string | null;
  }>;
  unreadCount(): Promise<number>;
  /** 404 when it is not the signed-in member's notification. Repeating it changes nothing. */
  markRead(notificationId: string): Promise<void>;
  markAllRead(): Promise<void>;
}

/** The signed-in member's membership ID in the current business. */
export async function currentMembershipId(): Promise<string> {
  const ctx = getContext();
  if (ctx.userId === undefined) throw new NotFoundError();
  const membership = await ctx.db.membership.findFirst({
    where: { userId: ctx.userId, status: 'active' },
    select: { id: true },
  });
  if (membership === null) throw new NotFoundError();
  return membership.id;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createNotifications(now: () => Date = () => new Date()): NotificationsService {
  return {
    async list({ cursor, limit, unread, exceptTypes }) {
      const ctx = getContext();
      const membershipId = await currentMembershipId();
      const rows = await ctx.db.notification.findMany({
        where: {
          membershipId,
          ...(unread === true ? { readAt: null } : {}),
          ...(exceptTypes === undefined ? {} : { type: { notIn: [...exceptTypes] } }),
          ...(cursor === undefined ? {} : { id: { lt: cursor } }),
        },
        orderBy: { id: 'desc' },
        take: limit + 1,
      });
      const page = rows.slice(0, limit);
      return {
        data: page.map((row) => ({
          id: row.id,
          type: row.type,
          title: row.title,
          body: row.body,
          link: row.link,
          entity:
            row.entityType === null || row.entityId === null
              ? null
              : { type: row.entityType, id: row.entityId },
          readAt: row.readAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
        })),
        nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
      };
    },

    async unreadCount() {
      const membershipId = await currentMembershipId();
      return getContext().db.notification.count({ where: { membershipId, readAt: null } });
    },

    async markRead(notificationId) {
      if (!UUID.test(notificationId)) throw new NotFoundError();
      const ctx = getContext();
      const membershipId = await currentMembershipId();
      const found = await ctx.db.notification.findFirst({
        where: { id: notificationId, membershipId },
        select: { id: true, readAt: true },
      });
      if (found === null) throw new NotFoundError();
      if (found.readAt !== null) return;
      await ctx.db.notification.updateMany({
        where: { id: notificationId, membershipId, readAt: null },
        data: { readAt: now() },
      });
    },

    async markAllRead() {
      const ctx = getContext();
      const membershipId = await currentMembershipId();
      await ctx.db.notification.updateMany({
        where: { membershipId, readAt: null },
        data: { readAt: now() },
      });
    },
  };
}
