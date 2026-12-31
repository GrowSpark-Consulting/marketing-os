/**
 * The two hidden system tasks of day 16 (CLAUDE.md rule 8: recorded in scheduled_tasks; hidden, so
 * the team cannot pause or cancel them):
 *
 * - `meta.leads_safety_net`: every 15 minutes while the business has a Page sending leads. One row
 *   per business that repeats in place: each run sets its own row back to `scheduled` with the next
 *   run and a new job ID (queueTaskRun), so runJob's final `done` no longer matches it. Started when
 *   a Page is subscribed (and again by any lead, if the chain was ever broken).
 * - `meta.leads_cleanup`: when the oldest raw lead payload or webhook event is 30 days old; repeats in
 *   place while there is something left to delete, and is started again by the next lead.
 */
import { getContext } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { queueTaskRun, scheduleTask, taskRunJobId } from '@marketing-os/queue';
import { metaLeadsCleanupJob, metaLeadsSafetyNetJob } from './jobs.js';

export const SAFETY_NET_INTERVAL_MS = 15 * 60 * 1000;
/** Recorded on the task row so Module 6 (includeSystem) shows it as repeating. */
export const SAFETY_NET_PATTERN = '*/15 * * * *';

async function waiting(tx: TenantTransaction, kind: string): Promise<boolean> {
  const row = await tx.scheduledTask.findFirst({
    where: { kind, hidden: true, status: { in: ['scheduled', 'running'] } },
    select: { id: true },
  });
  return row !== null;
}

function base() {
  const ctx = getContext();
  return { businessId: ctx.requireBusinessId(), correlationId: ctx.correlationId };
}

/** Starts the 15-minute safety net unless it is already waiting or running. */
export async function ensureSafetyNet(tx: TenantTransaction, from: Date): Promise<void> {
  if (await waiting(tx, metaLeadsSafetyNetJob.name)) return;
  const { taskId } = await scheduleTask(tx, metaLeadsSafetyNetJob, base(), {
    runAt: new Date(from.getTime() + SAFETY_NET_INTERVAL_MS),
    module: 'meta_ads',
    title: 'Check Facebook for leads the webhook missed',
    hidden: true,
  });
  await tx.scheduledTask.update({
    where: { id: taskId },
    data: { repeatPattern: SAFETY_NET_PATTERN },
  });
}

/** Starts the clean-up for `dueAt` unless one is already waiting (it is always due earlier). */
export async function ensureCleanup(tx: TenantTransaction, dueAt: Date): Promise<void> {
  if (await waiting(tx, metaLeadsCleanupJob.name)) return;
  await scheduleTask(tx, metaLeadsCleanupJob, base(), {
    runAt: dueAt,
    module: 'meta_ads',
    title: 'Delete raw Facebook lead data older than 30 days',
    hidden: true,
  });
}

/** A waiting task at another time (a new job through the outbox). Nothing happens when it no longer waits. */
export async function moveTask(
  tx: TenantTransaction,
  task: { id: string; kind: string; payload: unknown },
  runAt: Date,
): Promise<void> {
  const jobId = taskRunJobId(task.id);
  const moved = await tx.scheduledTask.updateMany({
    where: { id: task.id, status: 'scheduled' },
    data: { runAt, nextRunAt: runAt, queueJobId: jobId },
  });
  if (moved.count === 1) await queueTaskRun(tx, task, runAt, jobId);
}

/**
 * Sets the running task back to `scheduled` for `runAt` with a new job (through the outbox). False
 * when the row is not running any more (moved on): nothing is queued.
 */
export async function repeatTask(
  tx: TenantTransaction,
  taskId: string,
  runAt: Date,
): Promise<boolean> {
  const task = await tx.scheduledTask.findFirst({
    where: { id: taskId, status: 'running' },
    select: { id: true, kind: true, payload: true },
  });
  if (task === null) return false;
  const jobId = taskRunJobId(task.id);
  const moved = await tx.scheduledTask.updateMany({
    where: { id: task.id, status: 'running' },
    data: {
      status: 'scheduled',
      runAt,
      nextRunAt: runAt,
      queueJobId: jobId,
      lastResult: 'succeeded',
      failureReason: null,
    },
  });
  if (moved.count === 0) return false;
  await queueTaskRun(tx, task, runAt, jobId);
  return true;
}

/** Another waiting task of the same kind (two started at once): this one then stops repeating. */
export async function hasOtherWaiting(
  tx: TenantTransaction,
  kind: string,
  taskId: string,
): Promise<boolean> {
  const row = await tx.scheduledTask.findFirst({
    where: { kind, hidden: true, status: 'scheduled', id: { not: taskId } },
    select: { id: true },
  });
  return row !== null;
}
