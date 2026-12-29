/**
 * defineJob / runJob against the real PostgreSQL (Week 1 plan day 5): the payload check, the
 * business check (missing, deleted, suspended → refused, never retried), the job context, retry
 * rules, Sentry reporting and what reaches the logs.
 */
import { randomUUID } from 'node:crypto';
import {
  getContext,
  NotFoundError,
  ServiceUnavailableError,
  type ExecutionContext,
} from '@marketing-os/core';
import { UnrecoverableError } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineJob, JobPostponedError, runJob, type JobRun } from './define-job.js';
import { jobPayloadBaseSchema, jobType } from './job-type.js';
import {
  asSystem,
  captureLogs,
  createTestBusiness,
  recordingReporter,
  testDatabase,
} from './test/support.js';

const database = testDatabase();
let businessId: string;
let userId: string;
let otherBusinessId: string;

beforeAll(async () => {
  ({ businessId, userId } = await createTestBusiness(database, 'jobs'));
  ({ businessId: otherBusinessId } = await createTestBusiness(database, 'jobs-other'));
});
afterAll(() => database.close());

const probeJob = jobType({
  name: 'test.probe',
  queue: 'default',
  actor: 'ai',
  schema: jobPayloadBaseSchema.extend({ note: z.string().max(20) }),
});

interface Seen {
  ctx: ExecutionContext;
  settingKeys: string[];
}

function setup(handler?: (seen: Seen[]) => Promise<unknown>) {
  const seen: Seen[] = [];
  const logs = captureLogs();
  const reporter = recordingReporter();
  const definition = defineJob(probeJob, async ({ ctx }) => {
    const settings = await ctx.db.businessSetting.findMany({ select: { key: true } });
    seen.push({ ctx, settingKeys: settings.map((s) => s.key) });
    if (handler !== undefined) return handler(seen);
    return { ok: true };
  });
  const run = (data: unknown, extra: Partial<JobRun> = {}) =>
    runJob(
      definition,
      {
        id: `job-${randomUUID()}`,
        name: probeJob.name,
        data,
        attemptsMade: 0,
        maxAttempts: 5,
        ...extra,
      },
      { database, logger: logs.logger, errorReporter: reporter },
    );
  return { seen, logs, reporter, run };
}

const payload = (extra: Record<string, unknown> = {}) => ({
  businessId,
  correlationId: 'req-correlation-1',
  userId,
  note: 'hello',
  ...extra,
});

describe('runJob: refusals (never retried)', () => {
  it('an invalid payload is refused before anything runs; its values are not logged', async () => {
    const { seen, logs, reporter, run } = setup();
    const error = await run({ ...payload(), note: 'SECRET-VALUE-'.repeat(3) }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).toBe('invalid_payload');
    expect(seen).toHaveLength(0);
    expect(logs.text()).not.toContain('SECRET-VALUE');
    expect(reporter.reports).toHaveLength(0);
  });

  it.each([
    ['no business ID', { businessId: undefined }],
    ['no correlation ID', { correlationId: undefined }],
  ])('a payload with %s is refused', async (_what, change) => {
    const { seen, run } = setup();
    await expect(run(payload(change))).rejects.toThrow('invalid_payload');
    expect(seen).toHaveLength(0);
  });

  it('a business that does not exist is refused', async () => {
    const { seen, run } = setup();
    const error = await run(payload({ businessId: randomUUID() })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).toBe('business_not_found');
    expect(seen).toHaveLength(0);
  });

  it('a suspended or deleted business is refused', async () => {
    const { businessId: suspended } = await createTestBusiness(database, 'suspended');
    await asSystem(database, suspended, () =>
      getContext().db.business.update({ where: { id: suspended }, data: { status: 'suspended' } }),
    );
    const { businessId: deleted } = await createTestBusiness(database, 'deleted');
    await asSystem(database, deleted, () =>
      getContext().db.business.update({ where: { id: deleted }, data: { deletedAt: new Date() } }),
    );
    const { seen, run } = setup();
    await expect(run(payload({ businessId: suspended }))).rejects.toThrow('business_suspended');
    await expect(run(payload({ businessId: deleted }))).rejects.toThrow('business_not_found');
    expect(seen).toHaveLength(0);
  });

  it('a business whose deletion is scheduled is locked: the job waits, unless it is part of the deletion', async () => {
    const { businessId: locked } = await createTestBusiness(database, 'locked');
    const lock = (at: Date | null) =>
      asSystem(database, locked, () =>
        getContext().db.business.update({
          where: { id: locked },
          data: { deletionRequestedAt: at, deletionDueAt: at },
        }),
      );
    await lock(new Date());
    const { seen, run } = setup();
    await expect(run(payload({ businessId: locked }))).rejects.toBeInstanceOf(JobPostponedError);
    expect(seen).toHaveLength(0);
    const type = jobType({
      name: 'test.while_locked',
      queue: 'default',
      actor: 'system',
      whileLocked: true,
      schema: jobPayloadBaseSchema,
    });
    const ran = await runJob(
      defineJob(type, () => Promise.resolve('ran')),
      {
        id: 'job-x',
        name: type.name,
        data: { businessId: locked, correlationId: 'c' },
        attemptsMade: 0,
        maxAttempts: 1,
      },
      { database, logger: captureLogs().logger, errorReporter: recordingReporter() },
    );
    expect(ran).toBe('ran');
    await lock(null);
    await run(payload({ businessId: locked }));
    expect(seen).toHaveLength(1);
  });
});

describe('runJob: the job context', () => {
  it('sets business, tenant client, actor, user, job ID and correlation ID', async () => {
    const { seen, run } = setup();
    const jobId = `job-${randomUUID()}`;
    await expect(run(payload(), { id: jobId })).resolves.toEqual({ ok: true });
    const [first] = seen;
    expect(first?.ctx.businessId).toBe(businessId);
    expect(first?.ctx.actorType).toBe('ai');
    expect(first?.ctx.userId).toBe(userId);
    expect(first?.ctx.requestId).toBe(jobId);
    expect(first?.ctx.correlationId).toBe('req-correlation-1');
    expect(first?.ctx.role).toBeUndefined();
  });

  it("ctx.db only sees the job's own business", async () => {
    const { seen, run } = setup(async () => {
      const ctx = getContext();
      const businesses = await ctx.db.business.findMany({ select: { id: true } });
      return businesses.map((b) => b.id);
    });
    await expect(run(payload())).resolves.toEqual([businessId]);
    const other = await run(payload({ businessId: otherBusinessId, userId: undefined }));
    expect(other).toEqual([otherBusinessId]);
    expect(seen.map((s) => s.ctx.businessId)).toEqual([businessId, otherBusinessId]);
  });

  it('logs start and finish with IDs only, never the payload', async () => {
    const { logs, run } = setup();
    await run(payload({ note: 'PRIVATE-NOTE' }));
    expect(logs.text()).not.toContain('PRIVATE-NOTE');
    const done = logs.lines().find((line) => line.msg === 'job completed');
    expect(done).toMatchObject({
      jobName: 'test.probe',
      businessId,
      correlationId: 'req-correlation-1',
    });
  });
});

describe('runJob: failures and retries', () => {
  it('an outage is retried (plain Error with the code only) and not reported until the last attempt', async () => {
    const { reporter, run } = setup(() =>
      Promise.reject(new ServiceUnavailableError('OpenAI said: sk-proj-' + 'x'.repeat(30))),
    );
    const error = await run(payload(), { attemptsMade: 0, maxAttempts: 5 }).catch(
      (e: unknown) => e,
    );
    expect(error).not.toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).toBe('SERVICE_UNAVAILABLE');
    expect(reporter.reports).toHaveLength(0);

    const last = await run(payload(), { attemptsMade: 4, maxAttempts: 5 }).catch((e: unknown) => e);
    expect((last as Error).message).toBe('SERVICE_UNAVAILABLE');
    expect(reporter.reports).toHaveLength(1);
    expect(reporter.reports[0]?.tags).toMatchObject({ jobName: 'test.probe' });
  });

  it('an unexpected error is retried and reported once it is final', async () => {
    const { reporter, logs, run } = setup(() => Promise.reject(new Error('boom')));
    await expect(run(payload(), { attemptsMade: 1 })).rejects.toThrow('INTERNAL');
    expect(reporter.reports).toHaveLength(0);
    await expect(run(payload(), { attemptsMade: 4 })).rejects.toThrow('INTERNAL');
    expect(reporter.reports).toHaveLength(1);
    expect(logs.lines().some((l) => l.msg === 'job failed' && l.outcome === 'failed')).toBe(true);
  });

  it('a client-side AppError (4xx) is final at once and not sent to Sentry', async () => {
    const { reporter, run } = setup(() => Promise.reject(new NotFoundError()));
    const error = await run(payload()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).toBe('NOT_FOUND');
    expect(reporter.reports).toHaveLength(0);
  });
});
