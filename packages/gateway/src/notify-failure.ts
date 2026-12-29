import { randomUUID } from 'node:crypto';
import { getContext } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { enqueueInTransaction } from '@marketing-os/queue';
import { emailAlertJob, failureKey } from './jobs/email-alert.js';
import {
  APPROVER_ROLES,
  notifyRoles,
  notifyUsers,
  type NewNotification,
  type NotificationType,
} from './notifications.js';

/**
 * Something could not be sent or published (`broadcast.failed`, `post.failed`): Owners, Admins and the member who asked for
 * it are told, and those of them who want it get an email that links into the app. Call it once per failure, in the
 * transaction that marks your record as failed. No contact details or message text in `title` and `body`.
 */
export async function notifyFailure(
  tx: TenantTransaction,
  failure: Omit<NewNotification, 'type' | 'dedupeKey'> & {
    type: Extract<NotificationType, 'broadcast.failed' | 'post.failed'>;
    requestedByUserId: string | null;
  },
): Promise<void> {
  const ctx = getContext();
  const { requestedByUserId, ...notification } = failure;
  const entityId = randomUUID();
  const once = { ...notification, dedupeKey: failureKey(entityId) };
  await notifyRoles(APPROVER_ROLES, once, tx);
  if (requestedByUserId !== null) await notifyUsers([requestedByUserId], once, tx);
  await enqueueInTransaction(tx, emailAlertJob, {
    businessId: ctx.requireBusinessId(),
    correlationId: ctx.correlationId,
    ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
    alert: 'something_failed',
    entityId,
  });
}
