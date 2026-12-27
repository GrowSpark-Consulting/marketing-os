/**
 * Domain events through the outbox (DEV-A plan section 5; contracts shared/events.ts; day 16).
 *
 * An event is a job whose payload carries the versioned envelope (`event`). It is written with
 * `publishEvent(tx, event)` in the same transaction as the change, and its job ID is `event-{id}`,
 * so it is queued once even if the relay queues the row twice. Payloads hold IDs and flags only.
 *
 * `lead.received` (v1): a new lead from a Meta instant form (day 16) or a website form (Developer B,
 * Week 4). Imported contacts never write it (D24). Its consumer today only records that it was seen;
 * the WhatsApp instant reply (Developer B) is added to the worker's handler later.
 */
import { getContext } from '@marketing-os/core';
import { leadReceivedEventSchema, type LeadReceivedEvent } from '@marketing-os/contracts';
import { jobPayloadBaseSchema, jobType } from '../job-type.js';
import { enqueueInTransaction, type OutboxWriter } from '../outbox.js';

export const leadReceivedJob = jobType({
  name: 'lead.received',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ event: leadReceivedEventSchema }),
  jobId: (payload) => `event-${payload.event.id}`,
});

/**
 * Writes `lead.received` to the outbox in the caller's transaction. The envelope's business must be
 * the context's (enqueueInTransaction checks the payload's businessId).
 */
export async function publishLeadReceived(
  tx: OutboxWriter,
  event: LeadReceivedEvent,
): Promise<{ jobId: string }> {
  const ctx = getContext();
  const { jobId } = await enqueueInTransaction(tx, leadReceivedJob, {
    businessId: event.businessId,
    correlationId: ctx.correlationId,
    event,
  });
  return { jobId };
}
