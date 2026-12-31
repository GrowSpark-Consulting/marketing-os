/**
 * Domain events through the outbox (DEV-A plan section 5; contracts shared/events.ts; day 16).
 *
 * An event is a job whose payload carries the versioned envelope (`event`). It is written with
 * `publishEvent(tx, event)` in the same transaction as the change, and its job ID is `event-{id}`,
 * so it is queued once even if the relay queues the row twice. Payloads hold IDs and flags only.
 *
 * `lead.received` (v1): a new lead from a Meta instant form (day 16) or a website form (Developer B,
 * Week 4). Imported contacts never write it (D24). Its consumers: ../events.ts (D43).
 *
 * `module.metrics_reported` (v1, Week 8): a module's numbers of one day for the main dashboard (D46).
 *
 * The job checks the envelope only, so that a newer version is parked by the consumers that do not know it, instead of
 * failing here. What is published is checked in full.
 */
import { getContext } from '@marketing-os/core';
import {
  domainEventEnvelopeSchema,
  leadReceivedEventSchema,
  moduleMetricsReportedEventSchema,
  type DomainEventType,
  type LeadReceivedEvent,
  type ModuleMetricsReportedEvent,
} from '@marketing-os/contracts';
import { z } from 'zod';
import { jobPayloadBaseSchema, jobType } from '../job-type.js';
import { enqueueInTransaction, type OutboxWriter } from '../outbox.js';

const eventJob = <T extends DomainEventType>(type: T) =>
  jobType({
    name: type,
    queue: 'default',
    actor: 'system',
    schema: jobPayloadBaseSchema.extend({
      event: domainEventEnvelopeSchema.extend({ type: z.literal(type) }),
    }),
    attempts: 10,
    jobId: (payload) => `event-${payload.event.id}`,
  });

export const leadReceivedJob = eventJob('lead.received');
export const moduleMetricsReportedJob = eventJob('module.metrics_reported');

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
    event: leadReceivedEventSchema.parse(event),
  });
  return { jobId };
}

/** Writes `module.metrics_reported` to the outbox in the caller's transaction. */
export async function publishModuleMetrics(
  tx: OutboxWriter,
  event: ModuleMetricsReportedEvent,
): Promise<{ jobId: string }> {
  const { jobId } = await enqueueInTransaction(tx, moduleMetricsReportedJob, {
    businessId: event.businessId,
    correlationId: getContext().correlationId,
    event: moduleMetricsReportedEventSchema.parse(event),
  });
  return { jobId };
}
