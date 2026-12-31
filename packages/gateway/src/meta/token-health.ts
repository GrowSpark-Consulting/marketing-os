/**
 * The daily Meta check (Week 2 plan day 13; D23; day 15 adds the ad account and Page re-check, see
 * handlers.ts): one hidden scheduled task per connected business (CLAUDE.md rule 8: recorded in
 * scheduled_tasks; a system task, so Module 6 lists it only with includeSystem and nobody can pause
 * or cancel it). Each run schedules the next day's run while the connection is not disconnected.
 *
 * `checkTokenSoon` (Week 10): Meta refused a Page token while reading leads: the check runs now, not tomorrow.
 */
import type { TenantTransaction } from '@marketing-os/db';
import { getContext } from '@marketing-os/core';
import { scheduleTask } from '@marketing-os/queue';
import { notifyRoles } from '../notifications.js';
import { metaTokenHealthJob } from './jobs.js';
import { moveTask } from './lead-tasks.js';

/** The check runs this long after the previous one (or after the connect). */
export const TOKEN_HEALTH_INTERVAL_MS = 24 * 60 * 60 * 1000;

const utcDay = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Schedules the check for the day after `from`, unless one is already waiting (a reconnect on the
 * same day keeps the existing one).
 */
export async function scheduleTokenHealth(
  tx: TenantTransaction,
  connectionId: string,
  from: Date,
): Promise<void> {
  const ctx = getContext();
  const waiting = await tx.scheduledTask.findFirst({
    where: { kind: metaTokenHealthJob.name, status: 'scheduled', hidden: true },
    select: { id: true },
  });
  if (waiting !== null) return;
  const runAt = new Date(from.getTime() + TOKEN_HEALTH_INTERVAL_MS);
  await scheduleTask(
    tx,
    metaTokenHealthJob,
    {
      businessId: ctx.requireBusinessId(),
      correlationId: ctx.correlationId,
      connectionId,
      day: utcDay(runAt),
    },
    {
      runAt,
      module: 'meta_ads',
      title: 'Check the Facebook connection and ad accounts',
      hidden: true,
    },
  );
}

const HOUR = 60 * 60 * 1000;

/** Brings the waiting check forward to `at`, unless the last one was less than an hour ago. */
export async function checkTokenSoon(tx: TenantTransaction, at: Date): Promise<void> {
  const task = await tx.scheduledTask.findFirst({
    where: { kind: metaTokenHealthJob.name, status: 'scheduled', hidden: true },
    select: { id: true, kind: true, payload: true, runAt: true },
  });
  if (task === null || task.runAt.getTime() <= at.getTime()) return;
  const lastCheck = task.runAt.getTime() - TOKEN_HEALTH_INTERVAL_MS;
  if (at.getTime() - lastCheck < HOUR) return;
  await moveTask(tx, task, at);
}

const ATTENTION = {
  expiring: {
    title: 'Facebook connection expires soon',
    body: 'The Facebook connection stops working soon. The Owner can reconnect it in Connected Accounts.',
  },
  needs_reconnect: {
    title: 'Facebook connection needs a reconnect',
    body: 'Facebook no longer accepts the connection. The Owner can reconnect it in Connected Accounts.',
  },
} as const;

/**
 * Sets the connection's new status and, when it needs attention and did not before, tells the Owners: only they can
 * reconnect (CLAUDE.md rule 12). Whoever finds the problem first tells them, once (Week 10: only the daily check
 * did, and it stayed silent when a campaign sync had found it before).
 */
export async function changeConnectionStatus(
  tx: TenantTransaction,
  connectionId: string,
  status: 'active' | 'expiring' | 'needs_reconnect',
): Promise<void> {
  const changed = await tx.connectedAccount.updateMany({
    where: { id: connectionId, status: { not: status } },
    data: { status },
  });
  if (changed.count === 0 || status === 'active') return;
  await notifyRoles(
    ['owner'],
    {
      type: `meta.connection_${status}`,
      ...ATTENTION[status],
      path: '/settings/connections',
      entity: { type: 'connected_account', id: connectionId },
    },
    tx,
  );
}
