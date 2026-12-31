/**
 * Scheduled tasks whose job is gone (D49): every hour, and when a worker starts, each task that waits for a run is looked
 * up in Redis. When its job is not there (Redis was emptied or replaced), or ended before it could start the task, a new
 * run is queued for the same time; when that time has passed, now.
 *
 * Never twice: the task's row names the one job that may run it. `requeueLostRun` changes that name only while it is still
 * the one we looked up, so of two workers one succeeds, and a job that turns up after all is skipped by runJob.
 *
 * Not here: paused tasks (no job, on purpose; resuming queues one) and tasks that were `running` when Redis was lost.
 * Platform work without a business, so a timer (maintenance.ts), not a scheduled task. Logs counts only.
 */
import { randomUUID } from 'node:crypto';
import { getContext, runWithContext, type TenantDatabase } from '@marketing-os/core';
import type { ScheduledRun, TaskRecoveryStore } from '@marketing-os/db/task-recovery';
import {
  ADD_TIMEOUT_MS,
  findJobType,
  requeueLostRun,
  withTimeout,
  type Queues,
} from '@marketing-os/queue';

const PAGE = 500;
/** Looked up in Redis at the same time. */
const AT_ONCE = 25;

export interface TaskRecoveryCounts {
  /** Tasks that wait for a run. */
  checked: number;
  /** Queued again. */
  requeued: number;
  /** Not possible: this version does not know the job, or its payload is no longer valid. */
  failed: number;
}

export async function recoverLostTasks(deps: {
  store: TaskRecoveryStore;
  queues: Pick<Queues, 'get'>;
  database: TenantDatabase;
}): Promise<TaskRecoveryCounts> {
  const counts: TaskRecoveryCounts = { checked: 0, requeued: 0, failed: 0 };

  /** Throws while Redis cannot be read: then nothing is known, and the pass ends. */
  async function isLost(run: ScheduledRun, queue: Parameters<Queues['get']>[0]): Promise<boolean> {
    if (run.queueJobId === null) return true;
    const state = await withTimeout(
      deps.queues.get(queue).getJobState(run.queueJobId),
      ADD_TIMEOUT_MS,
      'looking up the job of a task',
    );
    // `failed` and still scheduled: refused, or the database was away, before it could start the task.
    return state === 'unknown' || state === 'failed';
  }

  const requeue = (run: ScheduledRun) =>
    runWithContext(
      {
        requestId: `task-recovery-${randomUUID()}`,
        actorType: 'system',
        database: deps.database,
        businessId: run.businessId,
      },
      () => getContext().db.$transaction((tx) => requeueLostRun(tx, run)),
    );

  let afterId: string | null = null;
  for (;;) {
    const page: ScheduledRun[] = await deps.store.listScheduledRuns({ afterId, limit: PAGE });
    const last = page.at(-1);
    if (last === undefined) return counts;
    afterId = last.taskId;
    counts.checked += page.length;
    for (let from = 0; from < page.length; from += AT_ONCE) {
      const lost = await Promise.all(
        page.slice(from, from + AT_ONCE).map(async (run) => {
          const type = findJobType(run.kind);
          if (type === undefined) {
            counts.failed += 1;
            return null;
          }
          return (await isLost(run, type.queue)) ? run : null;
        }),
      );
      for (const run of lost) {
        if (run === null) continue;
        try {
          if (await requeue(run)) counts.requeued += 1;
        } catch {
          // One task never holds up the others; the next pass tries it again.
          counts.failed += 1;
        }
      }
    }
  }
}
