/** Events and their consumers (D43) on the real PostgreSQL; the jobs run in-process (deliverOutbox). */
import { randomUUID } from 'node:crypto';
import { leadReceivedEventSchema, type LeadReceivedEvent } from '@marketing-os/contracts';
import { ConflictError, ServiceUnavailableError } from '@marketing-os/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { eventCounts, failedDeliveries, retryFailedDeliveries } from './event-report.js';
import {
  defineEventConsumer,
  EVENT_MAX_ATTEMPTS,
  EVENT_RETRY_DELAYS_MS,
  eventHandlers,
  type EventConsumer,
} from './events.js';
import { jobAttempts } from './job-type.js';
import { leadReceivedJob, publishLeadReceived } from './jobs/domain-events.js';
import { enqueueInTransaction } from './outbox.js';
import { deliverOutbox } from './testing.js';
import {
  asSystem,
  captureLogs,
  createTestBusiness,
  getContext,
  recordingReporter,
  testDatabase,
} from './test/support.js';

const database = testDatabase();
let businessId: string;
let theirs: string;
beforeAll(async () => {
  ({ businessId: theirs } = await createTestBusiness(database, 'events-other'));
});
beforeEach(async () => {
  ({ businessId } = await createTestBusiness(database, 'events'));
});
afterAll(() => database.close());

const inBusiness = <T>(fn: () => Promise<T>, id = businessId) => asSystem(database, id, fn);

function leadEvent(more: Partial<LeadReceivedEvent> = {}): LeadReceivedEvent {
  const leadId = randomUUID();
  return {
    id: randomUUID(),
    type: 'lead.received',
    version: 1,
    businessId,
    occurredAt: '2026-12-30T10:00:00.000Z',
    source: 'website_form',
    entityId: leadId,
    data: {
      leadId,
      contactId: randomUUID(),
      contactOutcome: 'created',
      hasPhone: true,
      hasEmail: false,
      consentGiven: { whatsapp: true, email: false },
      meta: null,
    },
    ...more,
  };
}
const publish = (event: LeadReceivedEvent) =>
  inBusiness(() => getContext().db.$transaction((tx) => publishLeadReceived(tx, event)));

/** A consumer that records what it gets and fails as told. */
function consumer(name: string, failures: Error[] = []) {
  const seen: { id: string; attempt: number }[] = [];
  const definition = defineEventConsumer<LeadReceivedEvent>({
    name,
    type: 'lead.received',
    versions: { 1: leadReceivedEventSchema },
    handle: ({ event, attempt }) => {
      seen.push({ id: event.id, attempt });
      const failure = failures.shift();
      return failure === undefined ? Promise.resolve() : Promise.reject(failure);
    },
  });
  return { definition, seen };
}

function runner(consumers: EventConsumer<never>[] | EventConsumer<LeadReceivedEvent>[]) {
  const logs = captureLogs();
  const reporter = recordingReporter();
  const clock = { now: new Date() };
  const handlers = eventHandlers(consumers, () => clock.now);
  const runtime = { database, logger: logs.logger, errorReporter: reporter };
  return {
    logs,
    reporter,
    clock,
    /** Runs what is due, until nothing new is queued. */
    async deliver() {
      while ((await deliverOutbox(businessId, handlers, runtime, () => clock.now)) > 0);
    },
  };
}
const deliveries = () =>
  inBusiness(() => getContext().db.eventDelivery.findMany({ orderBy: { consumer: 'asc' } }));

describe('an event and its consumers', () => {
  it('reaches every consumer once; the same event again is ignored', async () => {
    const a = consumer('first');
    const b = consumer('second');
    const run = runner([a.definition, b.definition]);
    const event = leadEvent();
    await publish(event);
    await run.deliver();
    await publish(event);
    await run.deliver();
    expect(a.seen).toEqual([{ id: event.id, attempt: 1 }]);
    expect(b.seen).toEqual([{ id: event.id, attempt: 1 }]);
    expect(await deliveries()).toMatchObject([
      {
        consumer: 'first',
        status: 'done',
        attempts: 1,
        retries: 0,
        processedAt: expect.any(Date) as Date,
      },
      { consumer: 'second', status: 'done', eventType: 'lead.received', eventVersion: 1 },
    ]);
    expect(await inBusiness(() => getContext().db.eventDelivery.count(), theirs)).toBe(0);
  });

  it('a new consumer gets events from its first deployment on, also an event repeated after it', async () => {
    const event = leadEvent();
    await publish(event);
    await runner([consumer('first').definition]).deliver();
    const later = consumer('later');
    await publish(event);
    await runner([consumer('first').definition, later.definition]).deliver();
    expect(later.seen).toHaveLength(1);
  });

  it('without consumers the event is only logged', async () => {
    await publish(leadEvent());
    const run = runner([]);
    await run.deliver();
    expect(await deliveries()).toEqual([]);
    expect(run.logs.text()).toContain('event dispatched');
  });

  it('refuses to publish an event that does not fit its schema, or names another business', async () => {
    await expect(publish(leadEvent({ entityId: 'x' }))).rejects.toThrow();
    await expect(publish(leadEvent({ businessId: theirs }))).rejects.toThrow('current context');
  });

  it('two consumers cannot share a name', () => {
    const { definition } = consumer('same');
    expect(() => eventHandlers([definition, definition])).toThrow('share a name');
    expect(() => consumer('Not a name')).toThrow('lower-case');
  });
});

describe('versions', () => {
  const futureEvent = () => ({ ...leadEvent(), version: 2, data: { somethingNew: true } });
  const publishRaw = (event: ReturnType<typeof futureEvent>) =>
    inBusiness(() =>
      enqueueInTransaction(getContext().db, leadReceivedJob, {
        businessId,
        correlationId: 'req-test',
        event,
      }),
    );

  it('parks a version it does not know, with a clear log and without an error', async () => {
    const a = consumer('first');
    const run = runner([a.definition]);
    await publishRaw(futureEvent());
    await run.deliver();
    expect(a.seen).toEqual([]);
    expect(await deliveries()).toMatchObject([
      { status: 'parked', lastError: 'unsupported_version', eventVersion: 2, attempts: 1 },
    ]);
    const line = run.logs.lines().find((entry) => entry.outcome === 'parked');
    expect(line).toMatchObject({ level: 'warn', version: 2, consumer: 'first' });
    expect(run.reporter.reports).toEqual([]);
  });

  it('a consumer that knows the new version gets it; one that does not is parked', async () => {
    const old = consumer('old');
    const seen: unknown[] = [];
    const knows = defineEventConsumer<unknown>({
      name: 'new',
      type: 'lead.received',
      versions: { 1: leadReceivedEventSchema, 2: z.looseObject({ version: z.literal(2) }) },
      handle: ({ event }) => Promise.resolve(seen.push(event)),
    });
    await publishRaw(futureEvent());
    await runner([old.definition, knows] as EventConsumer<never>[]).deliver();
    expect(seen).toMatchObject([{ version: 2, data: { somethingNew: true } }]);
    expect((await deliveries()).map((d) => [d.consumer, d.status])).toEqual([
      ['new', 'done'],
      ['old', 'parked'],
    ]);
  });
});

describe('failures', () => {
  it('tries again after the waits; the other consumer is not touched', async () => {
    const bad = consumer('bad', [new ServiceUnavailableError(), new Error('boom')]);
    const good = consumer('good');
    const run = runner([bad.definition, good.definition]);
    await publish(leadEvent());
    await run.deliver();
    expect(await deliveries()).toMatchObject([
      {
        consumer: 'bad',
        status: 'pending',
        attempts: 1,
        retries: 1,
        lastError: 'SERVICE_UNAVAILABLE',
        nextAttemptAt: new Date(run.clock.now.getTime() + (EVENT_RETRY_DELAYS_MS[0] ?? 0)),
      },
      { consumer: 'good', status: 'done' },
    ]);
    // Not yet.
    await run.deliver();
    expect(bad.seen).toHaveLength(1);
    for (const wait of EVENT_RETRY_DELAYS_MS.slice(0, 2)) {
      run.clock.now = new Date(run.clock.now.getTime() + wait);
      await run.deliver();
    }
    expect(bad.seen.map((s) => s.attempt)).toEqual([1, 2, 3]);
    expect(good.seen).toHaveLength(1);
    expect((await deliveries())[0]).toMatchObject({ status: 'done', retries: 2, lastError: null });
    expect(run.reporter.reports).toEqual([]);
  });

  it('gives up after the last try: dead, one error in the log and one report', async () => {
    const bad = consumer(
      'bad',
      Array.from({ length: 20 }, () => new Error('secret detail')),
    );
    const run = runner([bad.definition]);
    await publish(leadEvent());
    await run.deliver();
    for (const wait of EVENT_RETRY_DELAYS_MS.slice(0, -1)) {
      run.clock.now = new Date(run.clock.now.getTime() + wait);
      await run.deliver();
    }
    run.clock.now = new Date(run.clock.now.getTime() + (EVENT_RETRY_DELAYS_MS.at(-1) ?? 0));
    await expect(run.deliver()).rejects.toThrow('INTERNAL');
    expect(bad.seen).toHaveLength(EVENT_MAX_ATTEMPTS);
    const [dead] = await deliveries();
    expect(dead).toMatchObject({
      status: 'dead',
      attempts: EVENT_MAX_ATTEMPTS,
      nextAttemptAt: null,
    });
    expect(JSON.stringify(dead)).not.toContain('secret detail');
    expect(run.reporter.reports).toHaveLength(1);
    // The same job once more: nothing left to do.
    await run.deliver();
    expect(bad.seen).toHaveLength(EVENT_MAX_ATTEMPTS);
  });

  it('gives up at once when trying again cannot help', async () => {
    const bad = consumer('bad', [new ConflictError('no')]);
    const run = runner([bad.definition]);
    await publish(leadEvent());
    await expect(run.deliver()).rejects.toThrow();
    expect(await deliveries()).toMatchObject([
      { status: 'dead', attempts: 1, retries: 0, lastError: 'CONFLICT' },
    ]);
  });

  it('runs again when the process stopped in the middle, and not when it had finished', async () => {
    const a = consumer('first');
    const run = runner([a.definition]);
    await publish(leadEvent());
    const [dispatch, deliverJob] = eventHandlers([a.definition]);
    const runtime = { database, logger: run.logs.logger, errorReporter: run.reporter };
    await deliverOutbox(businessId, [dispatch], runtime);
    // Cut off after the claim: the row says processing, the job is still in the queue.
    await inBusiness(() =>
      getContext().db.eventDelivery.updateMany({ data: { status: 'processing', attempts: 1 } }),
    );
    await deliverOutbox(businessId, [deliverJob], runtime);
    expect(a.seen).toHaveLength(1);
    await inBusiness(() => getContext().db.outboxEvent.updateMany({ data: { sentAt: null } }));
    await run.deliver();
    expect(a.seen).toHaveLength(1);
  });

  it('its jobs outlive a short outage of the database', () => {
    expect(jobAttempts('lead.received')).toBe(10);
    expect(jobAttempts('event.deliver')).toBe(10);
    expect(jobAttempts('email.invitation')).toBeUndefined();
  });
});

describe('counts and failed deliveries', () => {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const counts = () => inBusiness(() => eventCounts(since));

  it('counts per event type and consumer, for this business only', async () => {
    const bad = consumer('bad', [new Error('x'), new ConflictError('no')]);
    const run = runner([bad.definition, consumer('good').definition]);
    await publish(leadEvent());
    await run.deliver();
    const bads = () =>
      counts().then((all) => all.find((c) => c.consumer === 'bad') as (typeof all)[0]);
    expect(await bads()).toEqual({
      eventType: 'lead.received',
      consumer: 'bad',
      delivered: 0,
      retried: 1,
      dead: 0,
      parked: 0,
      waiting: 1,
    });
    run.clock.now = new Date(run.clock.now.getTime() + 60_000);
    await expect(run.deliver()).rejects.toThrow();
    expect(await bads()).toMatchObject({ retried: 1, dead: 1, waiting: 0 });
    expect((await counts()).find((c) => c.consumer === 'good')).toMatchObject({ delivered: 1 });
    expect(await inBusiness(() => eventCounts(since), theirs)).toEqual([]);
    expect(await inBusiness(() => failedDeliveries(10), theirs)).toEqual([]);
    expect(await inBusiness(() => retryFailedDeliveries(10), theirs)).toBe(0);
  });

  it('a retry delivers what was given up, once', async () => {
    const bad = consumer('bad', [new ConflictError('no')]);
    const run = runner([bad.definition]);
    await publish(leadEvent());
    await expect(run.deliver()).rejects.toThrow();
    expect(await inBusiness(() => failedDeliveries(10))).toMatchObject([
      { consumer: 'bad', state: 'dead', lastError: 'CONFLICT', attempts: 1 },
    ]);
    const retried = await Promise.all([
      inBusiness(() => retryFailedDeliveries(10)),
      inBusiness(() => retryFailedDeliveries(10)),
    ]);
    expect(retried[0] + retried[1]).toBe(1);
    run.clock.now = new Date();
    await run.deliver();
    expect(bad.seen).toHaveLength(2);
    expect(await deliveries()).toMatchObject([{ status: 'done', retries: 1 }]);
    expect(await inBusiness(() => failedDeliveries(10))).toEqual([]);
  });

  it('finds a delivery whose job is gone, but not one that waits its turn', async () => {
    await publish(leadEvent());
    const [dispatch] = eventHandlers([consumer('first').definition]);
    const logs = captureLogs();
    await deliverOutbox(businessId, [dispatch], {
      database,
      logger: logs.logger,
      errorReporter: recordingReporter(),
    });
    expect(await inBusiness(() => failedDeliveries(10))).toEqual([]);
    const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
    expect(await inBusiness(() => failedDeliveries(10, later))).toMatchObject([{ state: 'stuck' }]);
  });
});
