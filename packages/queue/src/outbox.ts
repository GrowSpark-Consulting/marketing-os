/**
 * Writing to the outbox (Week 1 plan day 5). Code that changes data and needs a job calls
 * `enqueueInTransaction(tx, jobType, payload)` inside the SAME tenant transaction as the change:
 *
 *   await runSerializable(ctx.db, async (tx) => {
 *     const invitation = await tx.invitation.create({ … });
 *     await enqueueInTransaction(tx, invitationEmailJob, {
 *       businessId: ctx.requireBusinessId(), correlationId: ctx.correlationId, invitationId: invitation.id,
 *     });
 *   });
 *
 * If the transaction rolls back, no job is queued; if Redis is down, the row waits and the relay
 * (relay.ts) queues it when Redis is back.
 */
import { getContext, ContextError } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import type { z } from 'zod';
import type { JobPayloadSchema, JobType } from './job-type.js';
import { jobIdFor } from './queues.js';

/** The tenant client or a tenant transaction: only the outbox table is used. */
export type OutboxWriter = Pick<TenantTransaction, 'outboxEvent'>;

export async function enqueueInTransaction<S extends JobPayloadSchema>(
  tx: OutboxWriter,
  type: JobType<S>,
  input: z.input<S>,
): Promise<{ outboxEventId: string; jobId: string }> {
  const payload = type.schema.parse(input);
  const ctx = getContext();
  // The tenant client enforces it too; this names the mistake clearly.
  if (payload.businessId.toLowerCase() !== ctx.requireBusinessId()) {
    throw new ContextError('A job payload must name the business of the current context.');
  }
  const jobId = jobIdFor(type, payload);
  const row = await tx.outboxEvent.create({
    data: {
      businessId: ctx.requireBusinessId(),
      queue: type.queue,
      jobName: type.name,
      jobId,
      payload,
      correlationId: payload.correlationId,
    },
    select: { id: true },
  });
  return { outboxEventId: row.id, jobId };
}
