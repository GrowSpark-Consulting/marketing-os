/**
 * Queues, workers and the outbox relay against the real Redis and PostgreSQL (Week 1 plan day 5):
 * a forced failure retries with backoff, deterministic job IDs dedupe, a job for another or a missing
 * business is refused without retries, and outbox rows survive Redis being down and then flow.
 *
 * Every run uses its own BullMQ prefix, so it never shares queues with the dev worker or other runs.
 */
import { randomUUID } from 'node:crypto';
import { getContext } from '@marketing-os/core';
import { runSerializable } from '@marketing-os/db';
import { createOutboxRelayStore, type OutboxRelayStore } from '@marketing-os/db/outbox-relay';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineJob } from './define-job.js';
import { BACKGROUND_PRIORITY, jobPayloadBaseSchema, jobType } from './job-type.js';
import { enqueueInTransaction } from './outbox.js';
import { addJob, createQueues, producerConnection, type Queues } from './queues.js';
import { brainDraftJob } from './jobs/brain-sources.js';
import { createOutboxRelay, enqueueToQueues } from './relay.js';
import { deliverOutbox } from './testing.js';
import {
  asSystem,
  captureLogs,
  createTestBusiness,
  recordingReporter,
  requireEnv,
  testDatabase,
} from './test/support.js';
import { startWorkers, type Workers } from './worker.js';

const redisUrl = requireEnv('REDIS_URL');
const prefix = `mos-test-${randomUUID().slice(0, 8)}`;
const database = testDatabase();
const logs = captureLogs();
const reporter = recordingReporter();
const runtime = { database, logger: logs.logger, errorReporter: reporter };

let businessId: string;
let otherBusinessId: string;
let queues: Queues;
let workers: Workers;

/** Runs per job ID, and when each attempt happened. */
const attempts = new Map<string, number[]>();
const failFirst = new Map<string, number>();

const countedJob = jobType({
  name: 'test.counted',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ key: z.string(), failTimes: z.int().min(0).optional() }),
});
const onceJob = jobType({
  name: 'test.once',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ key: z.string() }),
  jobId: (p) => `test-once-${p.key}`,
});

const record = (key: string) => {
  const list = attempts.get(key) ?? [];
  list.push(Date.now());
  attempts.set(key, list);
  return list.length;
};

const definitions = [
  defineJob(countedJob, async ({ payload, ctx }) => {
    expect(ctx.businessId).toBe(payload.businessId);
    const n = record(payload.key);
    if (n <= (payload.failTimes ?? failFirst.get(payload.key) ?? 0)) {
      throw new Error('forced failure');
    }
    return Promise.resolve({ attempt: n });
  }),
  defineJob(onceJob, async ({ payload }) => {
    record(payload.key);
    return Promise.resolve({ ok: true });
  }),
];

async function waitFor<T>(
  what: string,
  check: () => Promise<T | undefined> | T | undefined,
  ms = 15_000,
) {
  const until = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function stateOf(jobId: string): Promise<string | undefined> {
  const job = await queues.get('default').getJob(jobId);
  return job === undefined ? undefined : job.getState();
}

beforeAll(async () => {
  ({ businessId } = await createTestBusiness(database, 'queue'));
  ({ businessId: otherBusinessId } = await createTestBusiness(database, 'queue-other'));
  // Short backoff so the retry test finishes quickly; the production defaults are unit-tested.
  queues = createQueues({
    redisUrl,
    prefix,
    jobOptions: { backoff: { type: 'exponential', delay: 100 } },
  });
  workers = startWorkers({ redisUrl, prefix, definitions, runtime });
});

afterAll(async () => {
  await workers.close();
  for (const name of ['default', 'ai'] as const) await queues.get(name).obliterate({ force: true });
  await queues.close();
  await database.close();
});

const base = () => ({ businessId, correlationId: `req-${randomUUID()}` });

describe('workers', () => {
  it('run a job in its business context', async () => {
    const key = randomUUID();
    const { jobId } = await addJob(queues, countedJob, { ...base(), key });
    await waitFor('completion', async () =>
      (await stateOf(jobId)) === 'completed' ? true : undefined,
    );
    expect(attempts.get(key)).toHaveLength(1);
  });

  it('retry a forced failure with exponential backoff, then succeed', async () => {
    const key = randomUUID();
    const { jobId } = await addJob(queues, countedJob, { ...base(), key, failTimes: 2 });
    await waitFor('completion', async () =>
      (await stateOf(jobId)) === 'completed' ? true : undefined,
    );
    const times = attempts.get(key) ?? [];
    expect(times).toHaveLength(3);
    // 100 ms, then 200 ms (2^(n-1) × delay).
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(90);
    expect((times[2] ?? 0) - (times[1] ?? 0)).toBeGreaterThanOrEqual(180);
    const job = await queues.get('default').getJob(jobId);
    expect(job?.returnvalue).toEqual({ attempt: 3 });
  });

  it('put a job of a locked business (D36) back for later, without using up an attempt', async () => {
    const { businessId: locked } = await createTestBusiness(database, 'locked-queue');
    const lock = (at: Date | null) =>
      database
        .forBusiness(locked)
        .business.updateMany({ data: { deletionRequestedAt: at, deletionDueAt: at } });
    await lock(new Date());
    const key = randomUUID();
    const { jobId } = await addJob(queues, countedJob, { ...base(), businessId: locked, key });
    await waitFor('delay', async () => ((await stateOf(jobId)) === 'delayed' ? true : undefined));
    const job = await queues.get('default').getJob(jobId);
    expect(job?.attemptsMade).toBe(0);
    expect(attempts.get(key)).toBeUndefined();
    // The deletion was cancelled: the job runs as if nothing had happened.
    await lock(null);
    await job?.promote();
    await waitFor('completion', async () =>
      (await stateOf(jobId)) === 'completed' ? true : undefined,
    );
    expect(attempts.get(key)).toHaveLength(1);
  });

  it('keep a job that failed 5 times as failed, with only an error code as reason', async () => {
    const key = randomUUID();
    const { jobId } = await addJob(queues, countedJob, { ...base(), key, failTimes: 99 });
    await waitFor('failure', async () => ((await stateOf(jobId)) === 'failed' ? true : undefined));
    const job = await queues.get('default').getJob(jobId);
    expect(job?.attemptsMade).toBe(5);
    expect(job?.failedReason).toBe('INTERNAL');
    expect(attempts.get(key)).toHaveLength(5);
    expect(reporter.reports.some((r) => r.tags?.jobId === jobId)).toBe(true);
  });

  it('ignore a second job with the same deterministic ID', async () => {
    const key = randomUUID();
    const first = await addJob(queues, onceJob, { ...base(), key });
    const second = await addJob(queues, onceJob, { ...base(), key });
    expect(second.jobId).toBe(first.jobId);
    await waitFor('completion', async () =>
      (await stateOf(first.jobId)) === 'completed' ? true : undefined,
    );
    await addJob(queues, onceJob, { ...base(), key });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(attempts.get(key)).toHaveLength(1);
  });

  it('refuse a job for a business that does not exist, without retrying', async () => {
    const key = randomUUID();
    const { jobId } = await addJob(queues, countedJob, {
      ...base(),
      businessId: randomUUID(),
      key,
    });
    await waitFor('failure', async () => ((await stateOf(jobId)) === 'failed' ? true : undefined));
    const job = await queues.get('default').getJob(jobId);
    expect(job?.attemptsMade).toBe(1);
    expect(job?.failedReason).toBe('business_not_found');
    expect(attempts.get(key)).toBeUndefined();
  });

  it('refuse a payload that was tampered with in Redis, without retrying', async () => {
    const raw = new Queue('default', { connection: producerConnection(redisUrl), prefix });
    const jobId = `tampered-${randomUUID()}`;
    await raw.add(countedJob.name, { correlationId: 'x', key: 'k' }, { jobId, attempts: 5 });
    await raw.close();
    await waitFor('failure', async () => ((await stateOf(jobId)) === 'failed' ? true : undefined));
    const job = await queues.get('default').getJob(jobId);
    expect(job?.failedReason).toBe('invalid_payload');
    expect(job?.attemptsMade).toBe(1);
  });
});

describe('a worker that dies in the middle of a job (Week 10)', () => {
  it('the job runs again on the next worker, and is given up loudly when it keeps killing it', async () => {
    const ownPrefix = `${prefix}-crash`;
    const own = createQueues({ redisUrl, prefix: ownPrefix });
    const heard = recordingReporter();
    const ownLogs = captureLogs();
    const closed: string[] = [];
    let runs = 0;
    /** Runs that never end: their worker "dies" while they run. */
    let dies = 1;
    const definition = defineJob(
      onceJob,
      () => {
        runs += 1;
        return runs <= dies ? new Promise(() => undefined) : Promise.resolve({ ok: true });
      },
      ({ payload }) => Promise.resolve(closed.push(payload.key)),
    );
    const start = () =>
      startWorkers({
        redisUrl,
        prefix: ownPrefix,
        definitions: [definition],
        runtime: { database, logger: ownLogs.logger, errorReporter: heard },
        stalledCheck: { lockDuration: 1000, stalledInterval: 300 },
      });
    const live: Workers[] = [];
    /** A worker that takes the job and is gone: its lock is not renewed any more. */
    const crashOne = async () => {
      const before = runs;
      const worker = start();
      await waitFor('the job to start', () => (runs > before ? true : undefined));
      await worker.close(true);
    };
    try {
      const first = await addJob(own, onceJob, { ...base(), key: randomUUID() });
      await crashOne();
      const healthy = start();
      live.push(healthy);
      await waitFor('completion', async () =>
        (await (await own.get('default').getJob(first.jobId))?.getState()) === 'completed'
          ? true
          : undefined,
      );
      expect(runs).toBe(2);
      expect(heard.reports).toEqual([]);
      await healthy.close();

      // This one brings down every worker.
      dies = Number.POSITIVE_INFINITY;
      const key = randomUUID();
      const { jobId } = await addJob(own, onceJob, { ...base(), key });
      for (let i = 0; i < 3; i += 1) await crashOne();
      live.push(start());
      await waitFor('giving up', async () =>
        (await (await own.get('default').getJob(jobId))?.getState()) === 'failed'
          ? true
          : undefined,
      );
      expect(runs).toBe(5);
      expect(closed).toEqual([key]);
      expect(heard.reports.map((r) => r.tags?.['alert'])).toEqual(['job_crashed_worker']);
      expect(ownLogs.text()).toContain('a worker died while it ran this job');
    } finally {
      for (const worker of live) await worker.close(true);
      await own.get('default').obliterate({ force: true });
      await own.close();
    }
  }, 60_000);
});

describe('outbox and relay', () => {
  /** Only this file's businesses: other test files and old local rows are left alone. */
  function scopedStore(): OutboxRelayStore {
    const store = createOutboxRelayStore(database);
    const mine = new Set([businessId, otherBusinessId]);
    return {
      ...store,
      // Read every pending row, not a first page: a local database collects unsent rows from other
      // test files (the API harness never runs the relay), and this test's rows are the newest.
      listPending: async (limit) =>
        (await store.listPending(1_000_000))
          .filter((row) => mine.has(row.businessId))
          .slice(0, limit),
    };
  }

  const writeEvent = (key: string, inBusiness = businessId) =>
    asSystem(database, inBusiness, () =>
      runSerializable(getContext().db, (tx) =>
        enqueueInTransaction(tx, onceJob, {
          businessId: inBusiness,
          correlationId: getContext().correlationId,
          key,
        }),
      ),
    );

  const rowOf = (id: string, inBusiness = businessId) =>
    asSystem(database, inBusiness, () => getContext().db.outboxEvent.findFirst({ where: { id } }));

  it('writes nothing when the transaction rolls back', async () => {
    const key = randomUUID();
    await expect(
      asSystem(database, businessId, () =>
        runSerializable(getContext().db, async (tx) => {
          await enqueueInTransaction(tx, onceJob, { ...base(), key });
          throw new Error('rollback');
        }),
      ),
    ).rejects.toThrow('rollback');
    const rows = await asSystem(database, businessId, () =>
      getContext().db.outboxEvent.findMany({ where: { jobId: `test-once-${key}` } }),
    );
    expect(rows).toEqual([]);
  });

  it("refuses a payload for another business than the context's", async () => {
    await expect(
      asSystem(database, businessId, () =>
        runSerializable(getContext().db, (tx) =>
          enqueueInTransaction(tx, onceJob, { ...base(), businessId: otherBusinessId, key: 'x' }),
        ),
      ),
    ).rejects.toThrow(/business of the current context/);
  });

  it('keeps rows while Redis is down, then queues them once it is back; the job runs once', async () => {
    const keyA = randomUUID();
    const keyB = randomUUID();
    const a = await writeEvent(keyA);
    const b = await writeEvent(keyB, otherBusinessId);

    // Redis "down": a queue on a port where nothing listens.
    const deadQueues = createQueues({ redisUrl: 'redis://127.0.0.1:1', prefix });
    const down = createOutboxRelay({
      store: scopedStore(),
      enqueue: enqueueToQueues(deadQueues),
      logger: logs.logger,
    });
    const failed = await down.tick();
    expect(failed).toEqual({ sent: 0, failed: 1 });
    await down.tick();
    await deadQueues.close();
    const waiting = await rowOf(a.outboxEventId);
    expect(waiting?.sentAt).toBeNull();
    expect(waiting?.attempts).toBeGreaterThanOrEqual(1);
    expect(waiting?.lastError).toMatch(/^[A-Za-z]+/);
    expect(attempts.get(keyA)).toBeUndefined();

    // Redis back.
    const up = createOutboxRelay({
      store: scopedStore(),
      enqueue: enqueueToQueues(queues),
      logger: logs.logger,
    });
    const result = await up.tick();
    expect(result.failed).toBe(0);
    expect(result.sent).toBeGreaterThanOrEqual(2);
    expect((await rowOf(a.outboxEventId))?.sentAt).toBeInstanceOf(Date);
    expect((await rowOf(b.outboxEventId, otherBusinessId))?.sentAt).toBeInstanceOf(Date);
    await waitFor('both jobs', () =>
      attempts.get(keyA)?.length === 1 && attempts.get(keyB)?.length === 1 ? true : undefined,
    );

    // A relay crash after queueing but before marking sent: queued again, BullMQ ignores the duplicate.
    await enqueueToQueues(queues)({
      id: a.outboxEventId,
      businessId,
      queue: 'default',
      jobName: onceJob.name,
      jobId: a.jobId,
      payload: { businessId, correlationId: 'req-again', key: keyA },
      correlationId: 'req-again',
      attempts: 0,
      runAt: null,
      createdAt: new Date(),
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(attempts.get(keyA)).toHaveLength(1);
  }, 30_000);

  it('rows that cannot be queued never hold up the others, and are reported once (Week 10)', async () => {
    const keys = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    // The two oldest rows are the bad ones: together they look like Redis being down.
    const events: Awaited<ReturnType<typeof writeEvent>>[] = [];
    for (const key of keys) events.push(await writeEvent(key));
    const bad = new Set(events.slice(0, 2).map((e) => e.outboxEventId));
    const heard = recordingReporter();
    let at = Date.now();
    const relay = createOutboxRelay({
      store: scopedStore(),
      enqueue: (row) =>
        bad.has(row.id) ? Promise.reject(new Error('refused')) : enqueueToQueues(queues)(row),
      logger: captureLogs().logger,
      errorReporter: heard,
      now: () => new Date(at),
    });
    for (let i = 0; i < 4; i += 1) {
      await relay.tick();
      // Something to queue in every tick, as in real life.
      events.push(await writeEvent(randomUUID()));
    }
    for (const event of events.slice(2, 4)) {
      expect((await rowOf(event.outboxEventId))?.sentAt).toBeInstanceOf(Date);
    }
    expect(heard.reports.map((r) => r.tags?.['alert'])).toEqual([
      'outbox_event_stuck',
      'outbox_event_stuck',
    ]);
    const triesOf = async () => (await rowOf(events[0]?.outboxEventId ?? ''))?.attempts;
    const tries = await triesOf();
    await relay.tick();
    // Put aside for a minute: not tried in every tick.
    expect(await triesOf()).toBe(tries);
    // Tried again later, and queued once nothing is wrong with them any more. No second report.
    at += 61_000;
    await relay.tick();
    expect(await triesOf()).toBe((tries ?? 0) + 1);
    bad.clear();
    at += 121_000;
    await relay.tick();
    expect((await rowOf(events[0]?.outboxEventId ?? ''))?.sentAt).toBeInstanceOf(Date);
    expect((await rowOf(events[1]?.outboxEventId ?? ''))?.sentAt).toBeInstanceOf(Date);
    expect(heard.reports).toHaveLength(2);
  }, 30_000);

  it('gives background job types their BullMQ priority; others get none (day 9)', async () => {
    const draftJobId = `brain-draft-${randomUUID()}`;
    const plainJobId = `plain-${randomUUID()}`;
    const row = (jobName: string, jobId: string) => ({
      id: randomUUID(),
      businessId,
      queue: 'ai',
      jobName,
      jobId,
      payload: { businessId, correlationId: 'req-priority', scanId: randomUUID() },
      correlationId: 'req-priority',
      attempts: 0,
      runAt: null,
      createdAt: new Date(),
    });
    await enqueueToQueues(queues)(row(brainDraftJob.name, draftJobId));
    await enqueueToQueues(queues)(row('test.unprioritized', plainJobId));
    const draft = await queues.get('ai').getJob(draftJobId);
    const plain = await queues.get('ai').getJob(plainJobId);
    expect(draft?.opts.priority).toBe(BACKGROUND_PRIORITY);
    expect(plain?.opts.priority ?? 0).toBe(0);
    await draft?.remove();
    await plain?.remove();
  });

  it('queues a row with runAt as a delayed job, and a past runAt at once (day 6)', async () => {
    const future = randomUUID();
    const past = randomUUID();
    const runAt = new Date(Date.now() + 60_000);
    const write = (key: string, at: Date) =>
      asSystem(database, businessId, () =>
        runSerializable(getContext().db, (tx) =>
          enqueueInTransaction(tx, onceJob, { ...base(), key }, { runAt: at }),
        ),
      );
    const later = await write(future, runAt);
    const now = await write(past, new Date(Date.now() - 1000));
    expect((await rowOf(later.outboxEventId))?.runAt?.toISOString()).toBe(runAt.toISOString());

    const relay = createOutboxRelay({
      store: scopedStore(),
      enqueue: enqueueToQueues(queues),
      logger: logs.logger,
    });
    await relay.tick();
    expect((await rowOf(later.outboxEventId))?.sentAt).toBeInstanceOf(Date);
    expect((await rowOf(now.outboxEventId))?.sentAt).toBeInstanceOf(Date);

    const delayed = await queues.get('default').getJob(later.jobId);
    expect(await delayed?.getState()).toBe('delayed');
    expect(delayed?.opts.delay).toBeGreaterThan(55_000);
    expect(delayed?.opts.delay).toBeLessThanOrEqual(60_000);
    await waitFor('the due job', () => (attempts.get(past)?.length === 1 ? true : undefined));
    expect(attempts.get(future)).toBeUndefined();
    await delayed?.remove();
  });

  it('takes a job ID chosen by the caller and refuses an invalid one (day 6)', async () => {
    const key = randomUUID();
    const jobId = `action-${randomUUID()}`;
    const written = await asSystem(database, businessId, () =>
      runSerializable(getContext().db, (tx) =>
        enqueueInTransaction(tx, onceJob, { ...base(), key }, { jobId }),
      ),
    );
    expect(written.jobId).toBe(jobId);
    expect((await rowOf(written.outboxEventId))?.jobId).toBe(jobId);
    await expect(
      asSystem(database, businessId, () =>
        runSerializable(getContext().db, (tx) =>
          enqueueInTransaction(tx, onceJob, { ...base(), key }, { jobId: 'bad:id' }),
        ),
      ),
    ).rejects.toThrow(/invalid job ID/);
  });

  it('deliverOutbox (tests) leaves rows that are not due yet (day 6)', async () => {
    const { businessId: own } = await createTestBusiness(database, 'queue-deliver');
    const key = randomUUID();
    const runAt = new Date(Date.now() + 60_000);
    const event = await asSystem(database, own, () =>
      runSerializable(getContext().db, (tx) =>
        enqueueInTransaction(
          tx,
          onceJob,
          { businessId: own, correlationId: 'req-deliver', key },
          { runAt },
        ),
      ),
    );
    expect(await deliverOutbox(own, definitions, runtime)).toBe(0);
    expect(attempts.get(key)).toBeUndefined();
    expect(
      await deliverOutbox(own, definitions, runtime, () => new Date(runAt.getTime() + 1)),
    ).toBe(1);
    expect(attempts.get(key)).toHaveLength(1);
    const row = await asSystem(database, own, () =>
      getContext().db.outboxEvent.findFirst({ where: { id: event.outboxEventId } }),
    );
    expect(row?.sentAt).toBeInstanceOf(Date);
  });

  it('start() polls every interval and stop() waits for the running pass', async () => {
    const key = randomUUID();
    const relay = createOutboxRelay({
      store: scopedStore(),
      enqueue: enqueueToQueues(queues),
      logger: logs.logger,
      intervalMs: 50,
    });
    relay.start();
    const event = await writeEvent(key);
    await waitFor('row sent', async () =>
      (await rowOf(event.outboxEventId))?.sentAt ? true : undefined,
    );
    await relay.stop();
    await waitFor('job ran', () => (attempts.get(key)?.length === 1 ? true : undefined));
  });
});
