/**
 * The hourly pass over deletions that stand still (D36), e.g. after an outage used up a job's attempts: their job is
 * queued again. Platform work without a business, so a timer (maintenance.ts), not a scheduled task.
 */
import { randomUUID } from 'node:crypto';
import { getContext, runWithContext, type Logger, type TenantDatabase } from '@marketing-os/core';
import type { BusinessErasureStore } from '@marketing-os/db/maintenance';
import { businessDeletionStopJob, businessEraseJob } from '@marketing-os/gateway';
import { enqueueInTransaction, type JobType } from '@marketing-os/queue';

const HOUR = 60 * 60 * 1000;

export async function resumeOverdueDeletions(deps: {
  store: Pick<BusinessErasureStore, 'listOverdue'>;
  database: TenantDatabase;
  logger: Logger;
  now: Date;
}): Promise<number> {
  const { now } = deps;
  const before = new Date(now.getTime() - HOUR);
  const overdue = await deps.store.listOverdue({ requestedBefore: before, dueBefore: before });
  // The same ID for the same hour: two workers queue it once.
  const hour = now.toISOString().slice(0, 13);
  const queue = async (type: JobType, businessId: string) => {
    await runWithContext(
      {
        requestId: `deletion-${randomUUID()}`,
        actorType: 'system',
        database: deps.database,
        businessId,
      },
      () =>
        getContext().db.$transaction((tx) =>
          enqueueInTransaction(
            tx,
            type,
            { businessId, correlationId: getContext().correlationId },
            { jobId: `${type.name}-${businessId}-${hour}` },
          ),
        ),
    );
  };
  let queued = 0;
  for (const [type, ids] of [
    [businessDeletionStopJob, overdue.stop],
    [businessEraseJob, overdue.erase],
  ] as const) {
    for (const id of ids) {
      try {
        await queue(type, id);
        queued += 1;
      } catch (error) {
        deps.logger.warn({ err: error, businessId: id }, 'deletion not resumed; next hour again');
      }
    }
  }
  return queued;
}
