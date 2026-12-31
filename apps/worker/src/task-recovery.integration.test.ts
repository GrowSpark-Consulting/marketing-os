/**
 * Scheduled tasks after Redis lost their jobs (D49): real PostgreSQL, real queues in Redis under their own prefix, and the
 * real relay, on the rows of this test's businesses only. What the pass may read across businesses:
 * packages/db cross-business.integration.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { getContext } from '@marketing-os/core';
import type { ScheduledRun, TaskRecoveryStore } from '@marketing-os/db/task-recovery';
import {
  createOutboxRelay,
  createQueues,
  defineJob,
  enqueueToQueues,
  jobPayloadBaseSchema,
  jobType,
  QUEUE_NAMES,
  runJob,
  scheduleTask,
} from '@marketing-os/queue';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMaintenance } from './maintenance.js';
import { recoverLostTasks } from './task-recovery.js';
import { createBrainHarness, type TestBusiness } from './test/brain-harness.js';

const harness = createBrainHarness('recovery');
const { database, logger, runtime } = harness;
const queues = createQueues({
  redisUrl: process.env.REDIS_URL ?? '',
  prefix: `test-recovery-${randomUUID().slice(0, 8)}`,
});
const HOUR = 3_600_000;

let runs = 0;
const job = defineJob(
  jobType({
    name: 'test.recovered_task',
    queue: 'default',
    actor: 'system',
    schema: jobPayloadBaseSchema,
  }),
  () => {
    runs += 1;
    return Promise.resolve();
  },
);

let mine: TestBusiness;
let theirs: TestBusiness;
const db = (business: TestBusiness) => database.forBusiness(business.businessId);

/** The rows of these two businesses, as the real store gives them. */
const store: TaskRecoveryStore = {
  async listScheduledRuns({ afterId, limit }) {
    const rows: ScheduledRun[] = [];
    for (const business of [mine, theirs]) {
      const found = await db(business).scheduledTask.findMany({ where: { status: 'scheduled' } });
      rows.push(...found.map(({ id, ...row }) => ({ taskId: id, ...row })));
    }
    return rows
      .sort((a, b) => (a.taskId < b.taskId ? -1 : 1))
      .filter((row) => afterId === null || row.taskId > afterId)
      .slice(0, Math.min(limit, 2));
  },
};
const recover = (from: Pick<typeof queues, 'get'> = queues) =>
  recoverLostTasks({ store, queues: from, database });

const relay = createOutboxRelay({
  store: {
    async listPending(limit) {
      const rows = [];
      for (const business of [mine, theirs]) {
        rows.push(
          ...(await db(business).outboxEvent.findMany({ where: { sentAt: null }, take: limit })),
        );
      }
      return rows;
    },
    async markSent(id, sentAt) {
      for (const business of [mine, theirs]) {
        await db(business).outboxEvent.updateMany({ where: { id }, data: { sentAt } });
      }
      return true;
    },
    recordFailure: () => Promise.resolve(),
  },
  enqueue: enqueueToQueues(queues),
  logger,
});

const schedule = (runAt: Date, business = mine) =>
  harness.as(business, () =>
    getContext().db.$transaction((tx) =>
      scheduleTask(
        tx,
        job.type,
        { businessId: business.businessId, correlationId: 'corr-recovery' },
        { runAt, module: 'brain', title: 'Test task' },
      ),
    ),
  );
const row = (taskId: string, business = mine) =>
  db(business).scheduledTask.findFirstOrThrow({ where: { id: taskId } });
const emptyRedis = async () => {
  for (const name of QUEUE_NAMES) await queues.get(name).obliterate({ force: true });
};
const jobs = () => queues.get('default').getJobs(['waiting', 'delayed', 'prioritized', 'failed']);
/** Runs a queued job as a worker would. */
const work = async (jobId: string | null) => {
  const queued = await queues.get('default').getJob(jobId ?? '');
  if (queued === undefined) throw new Error('No such job in Redis.');
  return runJob(
    job,
    { id: jobId ?? '', name: queued.name, data: queued.data, attemptsMade: 0, maxAttempts: 5 },
    runtime,
  );
};

beforeAll(async () => {
  mine = await harness.createBusiness('mine');
  theirs = await harness.createBusiness('theirs');
}, 60_000);
beforeEach(async () => {
  runs = 0;
  for (const business of [mine, theirs]) {
    await db(business).scheduledTask.updateMany({ data: { status: 'done', queueJobId: null } });
    await db(business).outboxEvent.updateMany({ data: { sentAt: new Date() } });
  }
  await emptyRedis();
});
afterAll(async () => {
  await emptyRedis();
  await queues.close();
  await database.close();
});

describe('scheduled tasks after Redis was lost', () => {
  it('leaves tasks alone whose job is there, or is still on its way', async () => {
    const sent = await schedule(new Date(Date.now() + HOUR));
    await relay.tick();
    const onItsWay = await schedule(new Date(Date.now() + HOUR));
    expect(await recover()).toEqual({ checked: 2, requeued: 0, failed: 0 });
    expect((await row(sent.taskId)).queueJobId).toBe(sent.jobId);
    expect((await row(onItsWay.taskId)).queueJobId).toBe(onItsWay.jobId);
  });

  it('queues every lost one again, once, at its own time, for each business', async () => {
    const runAt = new Date(Date.now() + 5 * HOUR);
    const tasks = [await schedule(runAt), await schedule(runAt), await schedule(runAt)];
    const other = await schedule(runAt, theirs);
    await relay.tick();
    await emptyRedis();
    expect(await jobs()).toEqual([]);

    expect(await recover()).toEqual({ checked: 4, requeued: 4, failed: 0 });
    // Again, before and after the relay queued them: nothing new.
    expect((await recover()).requeued).toBe(0);
    await relay.tick();
    expect((await recover()).requeued).toBe(0);

    const queued = await jobs();
    expect(queued).toHaveLength(4);
    for (const one of queued) {
      expect(Math.abs(one.timestamp + (one.opts.delay ?? 0) - runAt.getTime())).toBeLessThan(5000);
    }
    expect(queued.map((one) => one.data as unknown)).toContainEqual(
      expect.objectContaining({
        scheduledTaskId: other.taskId,
        businessId: theirs.businessId,
      }),
    );
    for (const { taskId, jobId } of tasks) {
      const now = await row(taskId);
      expect(now).toMatchObject({ status: 'scheduled', nextRunAt: runAt });
      expect(now.queueJobId).not.toBe(jobId);
    }
  });

  it('an overdue one runs once, also with two workers and when the lost job turns up again', async () => {
    const { taskId, jobId } = await schedule(new Date(Date.now() - 3 * HOUR));
    await relay.tick();
    const lost = await queues.get('default').getJob(jobId);
    await emptyRedis();
    const both = await Promise.all([recover(), recover()]);
    expect(both.map((counts) => counts.requeued).sort()).toEqual([0, 1]);
    await relay.tick();
    const [queued, ...more] = await jobs();
    expect(more).toEqual([]);
    expect(queued?.opts.delay ?? 0).toBe(0);

    await queues.get('default').add(job.type.name, lost?.data, { jobId });
    await expect(work(jobId)).rejects.toThrow('task_not_current');
    await work((await row(taskId)).queueJobId);
    expect(runs).toBe(1);
    expect((await row(taskId)).status).toBe('done');
    await emptyRedis();
    expect((await recover()).checked).toBe(0);
    expect(await jobs()).toEqual([]);
  });

  it('a job that failed before it could start its task does not hold it back', async () => {
    const { taskId, jobId } = await schedule(new Date(Date.now() - HOUR));
    await relay.tick();
    const dead = {
      getJobState: (id: string) =>
        id === jobId ? Promise.resolve('failed') : queues.get('default').getJobState(id),
    };
    expect((await recover({ get: () => dead as never })).requeued).toBe(1);
    await relay.tick();
    await work((await row(taskId)).queueJobId);
    expect(runs).toBe(1);
  });

  it('a paused task stays paused, and so does one that was paused meanwhile', async () => {
    const paused = await schedule(new Date(Date.now() - HOUR));
    const meanwhile = await schedule(new Date(Date.now() - HOUR));
    await relay.tick();
    await emptyRedis();
    const pause = (id: string) =>
      db(mine).scheduledTask.updateMany({
        where: { id },
        data: { status: 'paused', queueJobId: null },
      });
    await pause(paused.taskId);
    const slow = {
      getJobState: async () => {
        await pause(meanwhile.taskId);
        return 'unknown' as const;
      },
    };
    expect(await recover({ get: () => slow as never })).toEqual({
      checked: 1,
      requeued: 0,
      failed: 0,
    });
    expect((await row(meanwhile.taskId)).status).toBe('paused');
  });

  it('one that cannot be queued does not hold up the others', async () => {
    const unknown = await schedule(new Date(Date.now() - HOUR));
    await db(mine).scheduledTask.updateMany({
      where: { id: unknown.taskId },
      data: { kind: 'test.no_such_job' },
    });
    const broken = await schedule(new Date(Date.now() - HOUR));
    await db(mine).scheduledTask.updateMany({
      where: { id: broken.taskId },
      data: { payload: { businessId: 'not an ID' } },
    });
    await schedule(new Date(Date.now() - HOUR));
    await relay.tick();
    await emptyRedis();
    expect(await recover()).toEqual({ checked: 3, requeued: 1, failed: 2 });
    // Nothing half done.
    expect((await row(broken.taskId)).queueJobId).toBe(broken.jobId);
  });

  it('Redis away: nothing is changed, and the hourly pass goes on living', async () => {
    const { taskId, jobId } = await schedule(new Date(Date.now() - HOUR));
    await relay.tick();
    const gone = createQueues({ redisUrl: 'redis://127.0.0.1:1' });
    try {
      let tried = 0;
      const maintenance = createMaintenance({
        store: {
          deleteExpiredIdempotencyKeys: () => Promise.resolve({ businessKeys: 0, userKeys: 0 }),
        },
        logger,
        recoverTasks: () => {
          tried += 1;
          return recover(gone);
        },
      });
      await expect(maintenance.runOnce()).resolves.toBeUndefined();
      expect(tried).toBe(1);
      expect((await row(taskId)).queueJobId).toBe(jobId);
    } finally {
      await gone.close();
    }
  });
});
