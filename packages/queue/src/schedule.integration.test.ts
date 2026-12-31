/**
 * scheduleTask (rule 8): the scheduled_tasks row and the delayed outbox job are written together,
 * and runJob keeps the row's status in step with the run.
 */
import { randomUUID } from 'node:crypto';
import { getContext, NotFoundError, ServiceUnavailableError } from '@marketing-os/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineJob, runJob } from './define-job.js';
import { jobPayloadBaseSchema, jobType } from './job-type.js';
import { scheduleTask } from './schedule.js';
import {
  asSystem,
  captureLogs,
  createTestBusiness,
  recordingReporter,
  testDatabase,
} from './test/support.js';

const database = testDatabase();
let businessId: string;

beforeAll(async () => {
  ({ businessId } = await createTestBusiness(database, 'schedule'));
});
afterAll(() => database.close());

const cleanupJob = jobType({
  name: 'test.scheduled_cleanup',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ rowId: z.uuid() }),
});

async function schedule(runAt: Date) {
  return asSystem(database, businessId, () =>
    getContext().db.$transaction((tx) =>
      scheduleTask(
        tx,
        cleanupJob,
        { businessId, correlationId: 'corr-schedule', rowId: randomUUID() },
        { runAt, module: 'brain', title: 'Remove an unfinished upload' },
      ),
    ),
  );
}

const taskRow = (taskId: string) =>
  asSystem(database, businessId, () =>
    getContext().db.scheduledTask.findFirst({ where: { id: taskId } }),
  );

function runOnce(jobId: string, data: unknown, handler: () => Promise<unknown>, attemptsMade = 0) {
  return runJob(
    defineJob(cleanupJob, handler),
    { id: jobId, name: cleanupJob.name, data, attemptsMade, maxAttempts: 3 },
    { database, logger: captureLogs().logger, errorReporter: recordingReporter() },
  );
}

describe('scheduleTask', () => {
  it('records the task and queues the delayed job in the same transaction', async () => {
    const runAt = new Date(Date.now() + 60 * 60_000);
    const { taskId, jobId } = await schedule(runAt);
    const [task, outbox] = await asSystem(database, businessId, () =>
      Promise.all([
        getContext().db.scheduledTask.findFirst({ where: { id: taskId } }),
        getContext().db.outboxEvent.findFirst({ where: { jobId } }),
      ]),
    );
    expect(task).toMatchObject({
      module: 'brain',
      kind: 'test.scheduled_cleanup',
      title: 'Remove an unfinished upload',
      status: 'scheduled',
      runAt,
      nextRunAt: runAt,
      timezone: 'Asia/Kolkata',
      createdByType: 'system',
      queueJobId: jobId,
    });
    expect(outbox).toMatchObject({ jobName: 'test.scheduled_cleanup', runAt });
    expect(outbox?.payload).toEqual(task?.payload);
  });

  it('writes nothing when the transaction rolls back', async () => {
    let jobId = '';
    await expect(
      asSystem(database, businessId, () =>
        getContext().db.$transaction(async (tx) => {
          ({ jobId } = await scheduleTask(
            tx,
            cleanupJob,
            { businessId, correlationId: 'corr-schedule', rowId: randomUUID() },
            { runAt: new Date(), module: 'brain', title: 'Rolled back' },
          ));
          throw new Error('roll back');
        }),
      ),
    ).rejects.toThrow('roll back');
    const rows = await asSystem(database, businessId, () =>
      Promise.all([
        getContext().db.scheduledTask.count({ where: { queueJobId: jobId } }),
        getContext().db.outboxEvent.count({ where: { jobId } }),
      ]),
    );
    expect(rows).toEqual([0, 0]);
  });

  it('runJob marks the task running, then done', async () => {
    const { taskId, jobId } = await schedule(new Date());
    const outbox = await asSystem(database, businessId, () =>
      getContext().db.outboxEvent.findFirst({ where: { jobId } }),
    );
    let during: string | undefined;
    await runOnce(jobId, outbox?.payload, async () => {
      during = (await taskRow(taskId))?.status;
      return { ok: true };
    });
    expect(during).toBe('running');
    expect(await taskRow(taskId)).toMatchObject({
      status: 'done',
      lastResult: 'succeeded',
      nextRunAt: null,
      lastRunAt: expect.any(Date) as Date,
    });
  });

  it('stays running while a retry is coming; failed with the code on the last attempt', async () => {
    const { taskId, jobId } = await schedule(new Date());
    const outbox = await asSystem(database, businessId, () =>
      getContext().db.outboxEvent.findFirst({ where: { jobId } }),
    );
    const outage = () => Promise.reject(new ServiceUnavailableError());
    await expect(runOnce(jobId, outbox?.payload, outage)).rejects.toThrow();
    expect((await taskRow(taskId))?.status).toBe('running');
    await expect(runOnce(jobId, outbox?.payload, outage, 2)).rejects.toThrow();
    expect(await taskRow(taskId)).toMatchObject({
      status: 'failed',
      lastResult: 'failed',
      failureReason: 'SERVICE_UNAVAILABLE',
    });

    // A final (4xx) error fails it at once.
    const second = await schedule(new Date());
    const secondOutbox = await asSystem(database, businessId, () =>
      getContext().db.outboxEvent.findFirst({ where: { jobId: second.jobId } }),
    );
    await expect(
      runOnce(second.jobId, secondOutbox?.payload, () => Promise.reject(new NotFoundError())),
    ).rejects.toThrow();
    expect((await taskRow(second.taskId))?.failureReason).toBe('NOT_FOUND');
  });
});

describe('the task row decides which job runs (day 15)', () => {
  async function scheduled() {
    const { taskId, jobId } = await schedule(new Date());
    const outbox = await asSystem(database, businessId, () =>
      getContext().db.outboxEvent.findFirst({ where: { jobId } }),
    );
    return { taskId, jobId, payload: outbox?.payload };
  }

  const setTask = (
    taskId: string,
    data: { queueJobId?: string; status?: 'paused' | 'cancelled' },
  ) =>
    asSystem(database, businessId, () =>
      getContext().db.scheduledTask.updateMany({ where: { id: taskId }, data }),
    );

  it('every queued job names its task', async () => {
    const { taskId, payload } = await scheduled();
    expect((payload as { scheduledTaskId?: string }).scheduledTaskId).toBe(taskId);
    expect((await taskRow(taskId))?.payload).toMatchObject({ scheduledTaskId: taskId });
  });

  it('a job the registry replaced (reschedule, run now) is refused without running', async () => {
    const { taskId, jobId, payload } = await scheduled();
    await setTask(taskId, { queueJobId: `task-${taskId}-newer` });
    let ran = false;
    await expect(
      runOnce(jobId, payload, () => {
        ran = true;
        return Promise.resolve({ ok: true });
      }),
    ).rejects.toThrow('task_not_current');
    expect(ran).toBe(false);
    expect((await taskRow(taskId))?.status).toBe('scheduled');
  });

  it('a paused or cancelled task does not run, and keeps its status', async () => {
    for (const status of ['paused', 'cancelled'] as const) {
      const { taskId, jobId, payload } = await scheduled();
      await setTask(taskId, { status });
      let ran = false;
      await expect(
        runOnce(jobId, payload, () => {
          ran = true;
          return Promise.resolve({ ok: true });
        }),
      ).rejects.toThrow('task_not_current');
      expect(ran).toBe(false);
      expect((await taskRow(taskId))?.status).toBe(status);
    }
  });

  it('the same job delivered twice runs once', async () => {
    const { taskId, jobId, payload } = await scheduled();
    let runs = 0;
    const handler = () => {
      runs += 1;
      return Promise.resolve({ ok: true });
    };
    await runOnce(jobId, payload, handler);
    await expect(runOnce(jobId, payload, handler)).rejects.toThrow('task_not_current');
    expect(runs).toBe(1);
    expect((await taskRow(taskId))?.status).toBe('done');
  });
});

describe('a repeating task whose run failed for good (Week 10)', () => {
  const HOUR = 60 * 60 * 1000;
  const repeating = jobType({
    name: 'test.repeating',
    queue: 'default',
    actor: 'system',
    schema: jobPayloadBaseSchema,
    restartAfterMs: HOUR,
  });

  async function start() {
    const task = await asSystem(database, businessId, () =>
      getContext().db.$transaction((tx) =>
        scheduleTask(
          tx,
          repeating,
          { businessId, correlationId: 'corr-repeat' },
          { runAt: new Date(), module: 'brain', title: 'Repeats' },
        ),
      ),
    );
    return { ...task, data: await payloadOf(task.jobId) };
  }
  const payloadOf = async (jobId: string) =>
    (
      await asSystem(database, businessId, () =>
        getContext().db.outboxEvent.findFirst({ where: { jobId } }),
      )
    )?.payload;
  const run = (
    jobId: string,
    data: unknown,
    handler: () => Promise<unknown>,
    extra: { attemptsMade?: number; crashes?: number } = {},
  ) =>
    runJob(
      defineJob(repeating, handler),
      { id: jobId, name: repeating.name, data, attemptsMade: 2, maxAttempts: 3, ...extra },
      { database, logger: captureLogs().logger, errorReporter: recordingReporter() },
    );

  it('goes back in line with a new job, and that one runs', async () => {
    const { taskId, jobId, data } = await start();
    await expect(run(jobId, data, () => Promise.reject(new Error('bug')))).rejects.toThrow();
    const row = await taskRow(taskId);
    expect(row).toMatchObject({ status: 'scheduled', lastResult: 'failed' });
    expect((row?.nextRunAt?.getTime() ?? 0) - Date.now()).toBeGreaterThan(HOUR - 60_000);
    const next = row?.queueJobId ?? '';
    expect(next).not.toBe(jobId);
    // The old job cannot run it a second time.
    await expect(run(jobId, data, () => Promise.resolve('twice'))).rejects.toThrow(
      'task_not_current',
    );
    await run(next, await payloadOf(next), () => Promise.resolve({ ok: true }));
    expect((await taskRow(taskId))?.status).toBe('done');
  });

  it('also when its worker kept dying: the job is not run a fourth time', async () => {
    const { taskId, jobId, data } = await start();
    let ran = false;
    await expect(
      run(jobId, data, () => Promise.resolve((ran = true)), { attemptsMade: 0, crashes: 3 }),
    ).rejects.toThrow('worker_crashed');
    expect(ran).toBe(false);
    expect(await taskRow(taskId)).toMatchObject({
      status: 'scheduled',
      failureReason: 'worker_crashed',
    });
  });
});
