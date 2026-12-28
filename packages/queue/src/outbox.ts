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
 *
 * Options (day 6):
 * - `jobId`: a job ID chosen by the caller, e.g. `action-<approvalId>`, so an approved action can only
 *   ever become one job. Must be a valid job ID (job-type.ts).
 * - `runAt`: run no earlier than this (a BullMQ delayed job), e.g. expiring an approval.
 */
import { getContext, ContextError } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import type { z } from 'zod';
import type { JobPayloadSchema, JobType } from './job-type.js';
import { isValidJobId } from './job-type.js';
import { jobIdFor } from './queues.js';

/** The tenant client or a tenant transaction: only the outbox table is used. */
export type OutboxWriter = Pick<TenantTransaction, 'outboxEvent'>;

export interface EnqueueOptions {
  jobId?: string;
  runAt?: Date;
}

/** One row of the outbox, checked against its job type. */
export interface OutboxRow {
  businessId: string;
  queue: string;
  jobName: string;
  jobId: string;
  payload: JsonObject;
  correlationId: string;
  runAt?: Date;
}
type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
interface JsonObject {
  [key: string]: JsonValue;
}

/**
 * The row `enqueueInTransaction` writes, without writing it: for a store of packages/db that has to write the
 * change and the jobs of several businesses in one transaction (Meta's removal requests, D23).
 */
export function outboxRow<S extends JobPayloadSchema>(
  type: JobType<S>,
  input: z.input<S>,
  options: EnqueueOptions = {},
): OutboxRow {
  const payload = type.schema.parse(input);
  if (options.jobId !== undefined && !isValidJobId(options.jobId)) {
    throw new Error(`Job ${type.name}: invalid job ID.`);
  }
  return {
    businessId: payload.businessId.toLowerCase(),
    queue: type.queue,
    jobName: type.name,
    jobId: options.jobId ?? jobIdFor(type, payload),
    payload: payload as unknown as JsonObject,
    correlationId: payload.correlationId,
    ...(options.runAt === undefined ? {} : { runAt: options.runAt }),
  };
}

export async function enqueueInTransaction<S extends JobPayloadSchema>(
  tx: OutboxWriter,
  type: JobType<S>,
  input: z.input<S>,
  options: EnqueueOptions = {},
): Promise<{ outboxEventId: string; jobId: string }> {
  const data = outboxRow(type, input, options);
  // The tenant client enforces it too; this names the mistake clearly.
  if (data.businessId !== getContext().requireBusinessId()) {
    throw new ContextError('A job payload must name the business of the current context.');
  }
  const row = await tx.outboxEvent.create({ data, select: { id: true } });
  return { outboxEventId: row.id, jobId: data.jobId };
}
