/**
 * Consumers of domain events (Week 7; D43; docs/events/README.md).
 *
 *   const leadReply = defineEventConsumer({
 *     name: 'lead_reply', type: 'lead.received', versions: { 1: leadReceivedEventSchema },
 *     handle: async ({ event }) => { … },
 *   });
 *   jobDefinitions: [...eventHandlers([leadReply, teamAlert])]
 *
 * An event is one job (its publisher writes it to the outbox). That job writes one `event_deliveries` row and one
 * `event.deliver` job per consumer, in one transaction. So each consumer succeeds, waits and fails by itself.
 *
 * - The same event again: the row is there already, nothing happens (unique per consumer and event ID).
 * - A version the consumer does not know: the delivery is `parked`, with a warning in the log. Nothing crashes. After the
 *   deployment that knows it, `pnpm events:failed --business <id> --retry` delivers it.
 * - A failure is tried again after EVENT_RETRY_DELAYS_MS. After the last try, or when trying again cannot help (a 4xx
 *   AppError), the delivery is `dead`: an error in the log, Sentry, and the same command.
 *
 * At least once: when the process stops between the consumer's work and our "done", the consumer runs again for the same
 * event. A consumer must be able to repeat its work (a unique row, a dedupe key, an idempotency key).
 */
import { randomUUIDv7 } from 'node:crypto';
import {
  getContext,
  ValidationError,
  type ExecutionContext,
  type Logger,
} from '@marketing-os/core';
import type { DomainEventEnvelope, DomainEventType } from '@marketing-os/contracts';
import type { EventDelivery, TenantTransaction } from '@marketing-os/db';
import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import { defineJob, failureCode, isFinal } from './define-job.js';
import { jobPayloadBaseSchema, jobType } from './job-type.js';
import { leadReceivedJob, moduleMetricsReportedJob } from './jobs/domain-events.js';
import { enqueueInTransaction } from './outbox.js';

/** The waits before the 2nd, 3rd, … try. Eight tries in about four and a half hours. */
export const EVENT_RETRY_DELAYS_MS: readonly number[] = [
  5_000, 15_000, 60_000, 300_000, 900_000, 3_600_000, 10_800_000,
];
export const EVENT_MAX_ATTEMPTS = EVENT_RETRY_DELAYS_MS.length + 1;

export interface EventConsumerArgs<E> {
  event: E;
  /** 1 for the first try. */
  attempt: number;
  /** False on the last try and for errors that are final. */
  willRetry: (error: unknown) => boolean;
  logger: Logger;
  ctx: ExecutionContext;
}

export interface EventConsumer<E = unknown> {
  /** Stored with every delivery: never rename it. */
  readonly name: string;
  readonly type: DomainEventType;
  /** The versions this consumer understands, each with its schema. */
  readonly versions: Readonly<Record<number, z.ZodType<E>>>;
  handle(args: EventConsumerArgs<E>): Promise<unknown>;
}

const CONSUMER_NAME = /^[a-z][a-z0-9_]{0,63}$/;

export function defineEventConsumer<E>(consumer: EventConsumer<E>): EventConsumer<E> {
  if (!CONSUMER_NAME.test(consumer.name)) {
    throw new Error(`Event consumer "${consumer.name}": use lower-case letters, digits and _.`);
  }
  return Object.freeze({ ...consumer });
}

export const eventDeliverJob = jobType({
  name: 'event.deliver',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ deliveryId: z.uuid(), attempt: z.int().positive() }),
  // The consumer's own failures are tried again by us (above). These tries are for an outage of the database.
  attempts: 10,
});

type DeliveryWriter = Pick<TenantTransaction, 'eventDelivery' | 'outboxEvent'>;

/** Queues one try. Its delivery must be `pending` with `attempt - 1` tries. */
export async function queueDelivery(
  tx: DeliveryWriter,
  deliveryId: string,
  attempt: number,
  runAt?: Date,
): Promise<void> {
  const ctx = getContext();
  await enqueueInTransaction(
    tx,
    eventDeliverJob,
    {
      businessId: ctx.requireBusinessId(),
      correlationId: ctx.correlationId,
      deliveryId,
      attempt,
    },
    runAt === undefined ? {} : { runAt },
  );
}

/** Every consumer gets its delivery, once. Returns how many are new. */
async function dispatch(
  event: DomainEventEnvelope,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each consumer checks its events with its own schemas
  consumers: readonly EventConsumer<any>[],
): Promise<number> {
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();
  if (event.businessId.toLowerCase() !== businessId) {
    throw new ValidationError('The event names another business than its job.');
  }
  return ctx.db.$transaction(async (tx) => {
    let added = 0;
    for (const consumer of consumers) {
      const id = randomUUIDv7();
      const { count } = await tx.eventDelivery.createMany({
        data: [
          {
            id,
            businessId,
            eventId: event.id,
            eventType: event.type,
            eventVersion: event.version,
            consumer: consumer.name,
            event: event as object,
          },
        ],
        skipDuplicates: true,
      });
      if (count === 0) continue;
      await queueDelivery(tx, id, 1);
      added += 1;
    }
    return added;
  });
}

interface DeliverRun {
  delivery: EventDelivery;
  attempt: number;
  logger: Logger;
  now: () => Date;
}

/** Not an error of the consumer: this deployment does not know how to handle the event. */
async function park({ delivery, logger }: DeliverRun, reason: string) {
  await getContext().db.eventDelivery.update({
    where: { id: delivery.id },
    data: { status: 'parked', lastError: reason, nextAttemptAt: null },
  });
  logger.warn(
    { outcome: 'parked', reason, version: delivery.eventVersion },
    'event parked: this version is not known here; deliver it with pnpm events:failed --retry',
  );
  return { outcome: 'parked' as const };
}

async function giveUp({ delivery, attempt, logger }: DeliverRun, code: string): Promise<never> {
  await getContext().db.eventDelivery.update({
    where: { id: delivery.id },
    data: { status: 'dead', lastError: code, nextAttemptAt: null },
  });
  logger.error({ outcome: 'dead', code, attempts: attempt }, 'event given up');
  // Final for BullMQ too, and reported to Sentry once (runJob).
  throw new UnrecoverableError('event_dead');
}

async function deliver(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see dispatch
  consumer: EventConsumer<any> | undefined,
  run: DeliverRun,
) {
  const { delivery, attempt, logger, now } = run;
  const { db } = getContext();
  if (consumer === undefined) return park(run, 'unknown_consumer');
  const schema = consumer.versions[delivery.eventVersion];
  if (schema === undefined) return park(run, 'unsupported_version');
  const parsed: z.ZodSafeParseResult<unknown> = schema.safeParse(delivery.event);
  if (!parsed.success) return giveUp(run, 'invalid_event');

  const willRetry = (error: unknown) => !isFinal(error) && attempt < EVENT_MAX_ATTEMPTS;
  const started = Date.now();
  try {
    await consumer.handle({ event: parsed.data, attempt, willRetry, logger, ctx: getContext() });
  } catch (error) {
    const code = failureCode(error);
    if (!willRetry(error)) {
      logger.error({ err: error, code }, 'event consumer failed');
      return giveUp(run, code);
    }
    const nextAttemptAt = new Date(now().getTime() + (EVENT_RETRY_DELAYS_MS[attempt - 1] ?? 0));
    await db.$transaction(async (tx) => {
      await tx.eventDelivery.update({
        where: { id: delivery.id },
        data: { status: 'pending', lastError: code, nextAttemptAt, retries: { increment: 1 } },
      });
      await queueDelivery(tx, delivery.id, attempt + 1, nextAttemptAt);
    });
    logger.warn({ err: error, outcome: 'retried', code, nextAttemptAt }, 'event tried again later');
    return { outcome: 'retried' as const };
  }
  await db.eventDelivery.update({
    where: { id: delivery.id },
    data: { status: 'done', processedAt: now(), lastError: null, nextAttemptAt: null },
  });
  logger.info({ outcome: 'delivered', durationMs: Date.now() - started }, 'event delivered');
  return { outcome: 'delivered' as const };
}

/** The worker's jobs for all events: one per event type, and the delivery to a consumer. */
export function eventHandlers(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see dispatch
  consumers: readonly EventConsumer<any>[],
  now: () => Date = () => new Date(),
) {
  const byName = new Map(consumers.map((consumer) => [consumer.name, consumer]));
  if (byName.size !== consumers.length) throw new Error('Two event consumers share a name.');
  const consumersOf = (type: string) => consumers.filter((consumer) => consumer.type === type);

  const dispatched = async (event: DomainEventEnvelope, logger: Logger) => {
    const wanted = consumersOf(event.type);
    const added = await dispatch(event, wanted);
    const { id: eventId, type: eventType } = event;
    logger.info({ eventId, eventType, consumers: wanted.length, added }, 'event dispatched');
    return { consumers: wanted.length, added };
  };

  return [
    defineJob(leadReceivedJob, ({ payload, logger }) => dispatched(payload.event, logger)),
    defineJob(eventDeliverJob, async ({ payload, logger }) => {
      const { db } = getContext();
      const { deliveryId, attempt } = payload;
      // The claim. `processing` with this attempt: the same job again, after it was cut off.
      const { count } = await db.eventDelivery.updateMany({
        where: {
          id: deliveryId,
          OR: [
            { status: 'pending', attempts: attempt - 1 },
            { status: 'processing', attempts: attempt },
          ],
        },
        data: { status: 'processing', attempts: attempt },
      });
      if (count === 0) {
        logger.info({ deliveryId, outcome: 'repeat' }, 'event delivery already handled');
        return { outcome: 'repeat' as const };
      }
      const delivery = await db.eventDelivery.findFirstOrThrow({ where: { id: deliveryId } });
      const { eventId, eventType, consumer } = delivery;
      return deliver(byName.get(consumer), {
        delivery,
        attempt,
        logger: logger.child({ deliveryId, eventId, eventType, consumer }),
        now,
      });
    }),
    defineJob(moduleMetricsReportedJob, ({ payload, logger }) => dispatched(payload.event, logger)),
  ] as const;
}
