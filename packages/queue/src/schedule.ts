/**
 * scheduleTask (CLAUDE.md rule 8; Week 2 plan day 8): a delayed job that is also recorded in the
 * scheduled-task registry (scheduled_tasks), so Module 6 can list it. The row and the job (through
 * the outbox, with `runAt`) are written in the caller's transaction: both exist, or neither.
 *
 * The row is the source of truth (day 15). Its `queue_job_id` names the one job allowed to run it,
 * and every job queued for a task carries the task's ID (`scheduledTaskId`). runJob (define-job.ts)
 * claims the row before the handler runs: `running` only if the job is still the task's current one
 * and the task is `scheduled`; otherwise the job is skipped. So pause, cancel, reschedule, run now
 * and retry (the registry API, packages/gateway scheduled-tasks) only change the row and queue a new
 * job through the outbox: an old delayed job left in Redis can never do the work, and two clicks on
 * "Run now" run the task once.
 *
 * Repeating tasks (`repeat_pattern`) are recorded by the contract but no module creates one yet; the
 * worker's "back to scheduled with the next run" comes with the first repeating task.
 */
import { randomUUIDv7 } from 'node:crypto';
import type { SCHEDULED_TASK_MODULES } from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import type { z } from 'zod';
import { findJobType, type JobPayloadSchema, type JobType } from './job-type.js';
import { enqueueInTransaction, type OutboxWriter } from './outbox.js';

/** What scheduleTask needs from the transaction: the outbox, the registry and the timezone. */
export type ScheduleWriter = OutboxWriter & Pick<TenantTransaction, 'scheduledTask' | 'business'>;

export interface ScheduleTaskOptions {
  runAt: Date;
  module: (typeof SCHEDULED_TASK_MODULES)[number];
  /** Shown in Module 6, e.g. "Remove an unfinished brochure upload". No customer data. */
  title: string;
  /**
   * A system task (e.g. the daily Meta token check): recorded for rule 8 but not listed in Module 6
   * by default, and the team cannot pause, cancel or move it. Default false.
   */
  hidden?: boolean;
  /**
   * Day 15: the approval this task carries out (e.g. a post approved in the Approvals inbox, then
   * scheduled). Such a task keeps its approval rules: rescheduling it, running it now or retrying it
   * goes through the gateway again (gateway scheduled-tasks/change.ts).
   */
  approvalId?: string;
}

export async function scheduleTask<S extends JobPayloadSchema>(
  tx: ScheduleWriter,
  type: JobType<S>,
  input: z.input<S>,
  options: ScheduleTaskOptions,
): Promise<{ taskId: string; jobId: string }> {
  const ctx = getContext();
  const taskId = randomUUIDv7();
  const withTask = { ...input, scheduledTaskId: taskId } as z.input<S>;
  const payload = type.schema.parse(withTask);
  const { jobId } = await enqueueInTransaction(tx, type, withTask, { runAt: options.runAt });
  const business = await tx.business.findFirst({ select: { timezone: true } });
  await tx.scheduledTask.create({
    data: {
      id: taskId,
      businessId: ctx.requireBusinessId(),
      module: options.module,
      kind: type.name,
      title: options.title,
      payload: payload as object,
      runAt: options.runAt,
      nextRunAt: options.runAt,
      timezone: business?.timezone ?? 'Asia/Kolkata',
      createdByType: ctx.actorType,
      createdByUserId: ctx.userId ?? null,
      queueJobId: jobId,
      hidden: options.hidden ?? false,
      approvalId: options.approvalId ?? null,
    },
    select: { id: true },
  });
  return { taskId, jobId };
}

/** A registry run's job ID: new for every run, so BullMQ never drops it as a repeat of an old one. */
export function taskRunJobId(taskId: string): string {
  return `task-${taskId}-${randomUUIDv7()}`;
}

/**
 * Queues one run of an existing task (registry: resume, reschedule, run now, retry), through the
 * outbox in the caller's transaction. The caller stores `jobId` (default: a new one) as the task's
 * `queue_job_id` in the same transaction, first, so only that job may run the task.
 */
export async function queueTaskRun(
  tx: OutboxWriter,
  task: { id: string; kind: string; payload: unknown },
  runAt: Date,
  jobId: string = taskRunJobId(task.id),
): Promise<string> {
  const type = findJobType(task.kind);
  if (type === undefined) throw new Error(`Scheduled task kind ${task.kind} has no job type.`);
  const payload: unknown =
    typeof task.payload === 'object' && task.payload !== null
      ? { ...task.payload, scheduledTaskId: task.id }
      : task.payload;
  await enqueueInTransaction(tx, type, payload as z.input<typeof type.schema>, { jobId, runAt });
  return jobId;
}
