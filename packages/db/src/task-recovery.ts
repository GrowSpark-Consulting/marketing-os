/**
 * The scheduled tasks whose job may be lost (D49): Redis was emptied, or lost what it held. The worker's hourly pass
 * (apps/worker, task-recovery.ts) compares them with the jobs in Redis. It cannot know in which businesses, so this is
 * a read across businesses: a narrow subpath, `@marketing-os/db/task-recovery`, which ESLint and the import guard allow
 * in apps/worker only (approved exception, CLAUDE.md rule 8).
 *
 * It reads IDs and the job's name, never a title or a payload, and writes nothing. What is found is queued again in that
 * business's own context (packages/queue, `requeueLostRun`). Only tasks that wait for a run: a paused one has no job on
 * purpose. Not those of a business that is suspended or deleted, whose jobs would be refused; a locked one keeps its
 * jobs (D36).
 */
import { databaseClientOf, type Database } from './database.js';

export interface ScheduledRun {
  taskId: string;
  businessId: string;
  /** The job's name, e.g. media.cleanup. */
  kind: string;
  /** The one job that may run it; null: none, so it cannot run. */
  queueJobId: string | null;
}

export interface TaskRecoveryStore {
  /** One page in the order of the task IDs, after `afterId`. Empty: that was the last page. */
  listScheduledRuns(page: { afterId: string | null; limit: number }): Promise<ScheduledRun[]>;
}

export function createTaskRecoveryStore(database: Database): TaskRecoveryStore {
  const prisma = databaseClientOf(database);
  return {
    async listScheduledRuns({ afterId, limit }) {
      const rows = await prisma.scheduledTask.findMany({
        where: {
          status: 'scheduled',
          business: { status: { not: 'suspended' }, deletedAt: null },
          ...(afterId === null ? {} : { id: { gt: afterId } }),
        },
        orderBy: { id: 'asc' },
        take: limit,
        select: { id: true, businessId: true, kind: true, queueJobId: true },
      });
      return rows.map(({ id, ...row }) => ({ taskId: id, ...row }));
    },
  };
}
