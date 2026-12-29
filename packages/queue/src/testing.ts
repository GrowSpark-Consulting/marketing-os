/**
 * Test helper: delivers one business's pending outbox rows in-process, without Redis, by running
 * each row's job through runJob (the same checks and context as the worker) and marking it sent.
 * API tests use it to "send" invitation emails right after the request. Not used in production.
 *
 * It reads the outbox through the tenant client of that one business, so it never touches another
 * business's rows (tests in other files run at the same time). Rows with `runAt` later than `now`
 * (delayed jobs, e.g. approval expiry) wait, as they would in BullMQ.
 */
import { getContext, runWithContext } from '@marketing-os/core';
import { JobPostponedError, runJob, type JobDefinition, type JobRuntime } from './define-job.js';
import { definitionsByName } from './worker.js';

export async function deliverOutbox(
  businessId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each definition checks its own payload
  definitions: readonly JobDefinition<any>[],
  runtime: JobRuntime,
  now: () => Date = () => new Date(),
  /** 1: a failure is final. More: a job that throws may be tried again by the next delivery. */
  maxAttempts = 1,
): Promise<number> {
  const byName = definitionsByName(definitions);
  const rows = await runWithContext(
    {
      requestId: 'outbox-test-delivery',
      actorType: 'system',
      database: runtime.database,
      businessId,
    },
    () =>
      getContext().db.outboxEvent.findMany({
        where: { sentAt: null },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
  );
  let delivered = 0;
  for (const row of rows) {
    const definition = byName.get(row.jobName);
    if (definition === undefined) continue;
    if (row.runAt !== null && row.runAt > now()) continue;
    try {
      await runJob(
        definition,
        { id: row.jobId, name: row.jobName, data: row.payload, attemptsMade: 0, maxAttempts },
        runtime,
      );
    } catch (error) {
      // A locked business (D36): the job waits, as in the worker.
      if (error instanceof JobPostponedError) continue;
      throw error;
    }
    await runWithContext(
      {
        requestId: 'outbox-test-delivery',
        actorType: 'system',
        database: runtime.database,
        businessId,
      },
      async () => {
        await getContext().db.outboxEvent.update({
          where: { id: row.id },
          data: { sentAt: new Date() },
        });
      },
    );
    delivered += 1;
  }
  return delivered;
}
