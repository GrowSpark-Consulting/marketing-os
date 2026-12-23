/**
 * scheduleTask (CLAUDE.md rule 8; Week 2 plan day 8): a delayed job that is also recorded in the
 * scheduled-task registry (scheduled_tasks), so Module 6 can list it. The row and the job (through
 * the outbox, with `runAt`) are written in the caller's transaction: both exist, or neither.
 *
 * runJob (define-job.ts) keeps the row's status in step: `running` when the job starts, `done` when
 * it finishes, `failed` (with the error code) when it will not be retried again.
 *
 * Day 9 builds the one-off case (the brochure upload clean-up). Repeating tasks and the Module 6
 * actions (pause, reschedule, cancel, run now, retry) come with the Module 6 API.
 */
import type { SCHEDULED_TASK_MODULES } from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import type { z } from 'zod';
import type { JobPayloadSchema, JobType } from './job-type.js';
import { enqueueInTransaction, type OutboxWriter } from './outbox.js';

/** What scheduleTask needs from the transaction: the outbox, the registry and the timezone. */
export type ScheduleWriter = OutboxWriter & Pick<TenantTransaction, 'scheduledTask' | 'business'>;

export interface ScheduleTaskOptions {
  runAt: Date;
  module: (typeof SCHEDULED_TASK_MODULES)[number];
  /** Shown in Module 6, e.g. "Remove an unfinished brochure upload". No customer data. */
  title: string;
  /**
   * A system task (e.g. the daily Meta token check): recorded for rule 8 but not listed in Module 6.
   * Default false.
   */
  hidden?: boolean;
}

export async function scheduleTask<S extends JobPayloadSchema>(
  tx: ScheduleWriter,
  type: JobType<S>,
  input: z.input<S>,
  options: ScheduleTaskOptions,
): Promise<{ taskId: string; jobId: string }> {
  const ctx = getContext();
  const { jobId } = await enqueueInTransaction(tx, type, input, { runAt: options.runAt });
  const business = await tx.business.findFirst({ select: { timezone: true } });
  const task = await tx.scheduledTask.create({
    data: {
      businessId: ctx.requireBusinessId(),
      module: options.module,
      kind: type.name,
      title: options.title,
      payload: type.schema.parse(input) as object,
      runAt: options.runAt,
      nextRunAt: options.runAt,
      timezone: business?.timezone ?? 'Asia/Kolkata',
      createdByType: ctx.actorType,
      createdByUserId: ctx.userId ?? null,
      queueJobId: jobId,
      hidden: options.hidden ?? false,
    },
    select: { id: true },
  });
  return { taskId: task.id, jobId };
}
