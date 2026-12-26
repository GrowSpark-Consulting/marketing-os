/**
 * The scheduled-task registry API (V1 plan 3.7, Module 6; Week 3 plan day 15; CLAUDE.md rule 23:
 * success, invalid input, wrong role, another business's data). Tasks are created the way modules
 * create them (scheduleTask in the business's context); the service is in packages/gateway
 * (scheduled-tasks/), the claim that makes an old job harmless in packages/queue (runJob).
 */
import { randomUUID } from 'node:crypto';
import {
  actionResultSchema,
  approvalSchema,
  scheduledTaskListSchema,
  scheduledTaskSchema,
  type ActivityList,
  type Member,
  type ScheduledTask,
} from '@marketing-os/contracts';
import {
  createLogger,
  getContext,
  noopErrorReporter,
  NotFoundError,
  runWithContext,
} from '@marketing-os/core';
import {
  defineJob,
  jobPayloadBaseSchema,
  jobType,
  runJob,
  scheduleTask,
} from '@marketing-os/queue';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('st-owner');
const admin = h.user('st-admin');
const editor = h.user('st-editor');
const viewer = h.user('st-viewer');
const outsider = h.user('st-outsider');
let businessId: string;
let otherBusinessId: string;
let ownerUserId: string;

const base = (id = businessId) => `/api/v1/businesses/${id}`;
const get = (as: TestUser, path: string, id = businessId) =>
  request(h.app)
    .get(`${base(id)}${path}`)
    .set('Authorization', `Bearer ${as.token}`);
const post = (as: TestUser, path: string, body: object = {}, id = businessId) =>
  request(h.app)
    .post(`${base(id)}${path}`)
    .set('Authorization', `Bearer ${as.token}`)
    .send(body);

/** A module's job (IDs only), as a scheduled post would carry. */
const postJob = jobType({
  name: 'test.registry_post',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ postId: z.uuid() }),
});

const HOUR = 60 * 60_000;
const later = (ms: number) => new Date(h.clock.now.getTime() + ms);
const iso = (date: Date) => date.toISOString();

function inBusiness<T>(fn: () => Promise<T>, business = businessId): Promise<T> {
  return runWithContext(
    {
      requestId: `test-${randomUUID()}`,
      actorType: 'system',
      database: h.database,
      businessId: business,
    },
    fn,
  );
}

interface TaskOptions {
  runAt?: Date;
  module?: 'social' | 'meta_ads' | 'brain';
  title?: string;
  hidden?: boolean;
  approvalId?: string;
  actor?: 'system' | 'ai' | 'user';
}

/** A task scheduled the way a module schedules one. */
async function createTask(options: TaskOptions = {}, business = businessId): Promise<string> {
  const actorType = options.actor ?? 'system';
  const { taskId } = await runWithContext(
    {
      requestId: `test-${randomUUID()}`,
      actorType,
      database: h.database,
      businessId: business,
      ...(actorType === 'user' ? { userId: ownerUserId } : {}),
    },
    () =>
      getContext().db.$transaction((tx) =>
        scheduleTask(
          tx,
          postJob,
          { businessId: business, correlationId: 'corr-registry', postId: randomUUID() },
          {
            runAt: options.runAt ?? later(2 * HOUR),
            module: options.module ?? 'social',
            title: options.title ?? 'Publish a post',
            ...(options.hidden === undefined ? {} : { hidden: options.hidden }),
            ...(options.approvalId === undefined ? {} : { approvalId: options.approvalId }),
          },
        ),
      ),
  );
  return taskId;
}

const taskRow = (taskId: string) =>
  inBusiness(() => getContext().db.scheduledTask.findFirst({ where: { id: taskId } }));

/** The jobs queued for a task, oldest first (outbox rows whose payload names it). */
async function jobsOf(taskId: string) {
  const rows = await inBusiness(() =>
    getContext().db.outboxEvent.findMany({
      where: { jobName: postJob.name },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { jobId: true, runAt: true, payload: true },
    }),
  );
  return rows.filter(
    (row) => (row.payload as { scheduledTaskId?: string }).scheduledTaskId === taskId,
  );
}

const silentRuntime = {
  database: h.database,
  logger: createLogger({ level: 'silent' }),
  errorReporter: noopErrorReporter,
};

/** Delivers every job ever queued for the task, as the worker would; returns how often it ran. */
async function deliverAll(taskId: string, handler: () => Promise<unknown>): Promise<number> {
  let runs = 0;
  const definition = defineJob(postJob, async () => {
    runs += 1;
    return handler();
  });
  for (const job of await jobsOf(taskId)) {
    await runJob(
      definition,
      { id: job.jobId, name: postJob.name, data: job.payload, attemptsMade: 0, maxAttempts: 1 },
      silentRuntime,
    ).catch(() => undefined);
  }
  return runs;
}

async function task(taskId: string, as: TestUser = viewer): Promise<ScheduledTask> {
  const res = await get(as, `/scheduled-tasks/${taskId}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return scheduledTaskSchema.parse(res.body);
}

async function activityOf(taskId: string, action: string) {
  const res = await get(
    owner,
    `/activity?action=${action}&entityType=scheduled_task&entityId=${taskId}&limit=100`,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as ActivityList).data;
}

/** An approval a task carries out: an Editor's request, approved (or still pending) by the Owner. */
async function approval(approve = true): Promise<string> {
  const res = await post(editor, '/actions', { type: 'test.broadcast', input: { recipients: 4 } });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const result = actionResultSchema.parse(res.body);
  if (result.outcome !== 'pending_approval') throw new Error('expected an approval');
  if (approve) {
    const approved = await post(owner, `/approvals/${result.approval.id}/approve`);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  }
  return result.approval.id;
}

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Registry Co')).id;
  otherBusinessId = (await h.createBusiness(outsider, 'Other Registry Co')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  const members = await get(owner, '/members?limit=100');
  const me = (members.body as { data: Member[] }).data.find((m) => m.email === owner.email);
  if (me === undefined) throw new Error('owner not listed');
  ownerUserId = me.userId;
});

afterAll(() => h.close());

describe('GET …/scheduled-tasks and …/scheduled-tasks/{taskId}', () => {
  it('every role lists, soonest first; system tasks only with includeSystem=true', async () => {
    const soon = await createTask({ runAt: later(1 * HOUR), title: 'Publish the morning post' });
    const after = await createTask({ runAt: later(3 * HOUR) });
    const system = await createTask({ runAt: later(30 * 60_000), hidden: true });
    for (const as of [owner, admin, editor, viewer]) {
      const res = await get(as, '/scheduled-tasks?limit=100');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const ids = scheduledTaskListSchema.parse(res.body).data.map((t) => t.id);
      expect(ids).toContain(soon);
      expect(ids).not.toContain(system);
      expect(ids.indexOf(soon)).toBeLessThan(ids.indexOf(after));
    }
    const all = scheduledTaskListSchema.parse(
      (await get(viewer, '/scheduled-tasks?includeSystem=true&limit=100')).body,
    );
    expect(all.data.find((t) => t.id === system)).toMatchObject({ system: true });

    const one = await task(soon);
    expect(one).toMatchObject({
      id: soon,
      module: 'social',
      kind: 'test.registry_post',
      title: 'Publish the morning post',
      status: 'scheduled',
      runAt: iso(later(1 * HOUR)),
      nextRunAt: iso(later(1 * HOUR)),
      repeat: null,
      timezone: 'Asia/Kolkata',
      lastRunAt: null,
      createdBy: { type: 'system', userId: null, name: null },
      approval: null,
      system: false,
      pendingChange: null,
    });
    // The job's payload and queue IDs never leave the server.
    const raw = (await get(viewer, `/scheduled-tasks/${soon}`)).body as Record<string, unknown>;
    expect(Object.keys(raw)).not.toContain('payload');
    expect(Object.keys(raw)).not.toContain('queueJobId');
    // A system task can be viewed.
    expect((await task(system)).system).toBe(true);
  });

  it('filters by module, status, creator and next-run range, and pages with a cursor', async () => {
    const ads = await createTask({ module: 'meta_ads', title: 'Start the ad' });
    const byAi = await createTask({ actor: 'ai' });
    const byOwner = await createTask({ actor: 'user' });
    const far = later(500 * HOUR);
    const farTask = await createTask({ runAt: far });
    const paused = await createTask();
    expect((await post(editor, `/scheduled-tasks/${paused}/pause`)).status).toBe(200);

    const list = async (query: string) => {
      const res = await get(owner, `/scheduled-tasks?limit=100&${query}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return scheduledTaskListSchema.parse(res.body).data;
    };
    const byModule = await list('module=meta_ads');
    expect(byModule.map((t) => t.id)).toContain(ads);
    expect(byModule.every((t) => t.module === 'meta_ads')).toBe(true);
    const byStatus = await list('status=paused');
    expect(byStatus.map((t) => t.id)).toContain(paused);
    expect(byStatus.every((t) => t.status === 'paused')).toBe(true);
    const ai = await list('createdBy=ai');
    expect(ai.map((t) => t.id)).toEqual([byAi]);
    const users = await list('createdBy=user');
    expect(users.find((t) => t.id === byOwner)?.createdBy).toEqual({
      type: 'user',
      userId: ownerUserId,
      name: owner.name,
    });
    expect(users.every((t) => t.createdBy.type === 'user')).toBe(true);
    const range = await list(
      `from=${iso(new Date(far.getTime() - HOUR))}&to=${iso(new Date(far.getTime() + HOUR))}`,
    );
    expect(range.map((t) => t.id)).toEqual([farTask]);
    expect(await list(`from=${iso(new Date(far.getTime() + HOUR))}`)).toEqual([]);

    // Pages: every task once, in order.
    const everything = (await list('includeSystem=true')).map((t) => t.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await get(
        owner,
        `/scheduled-tasks?includeSystem=true&limit=2${cursor === null ? '' : `&cursor=${cursor}`}`,
      );
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const page = scheduledTaskListSchema.parse(res.body);
      seen.push(...page.data.map((t) => t.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual(everything);
  });

  it('invalid query → 400', async () => {
    for (const query of [
      '?status=finished',
      '?module=nope',
      '?createdBy=robot',
      '?limit=0',
      '?limit=101',
      '?cursor=bad',
      '?includeSystem=yes',
      '?from=yesterday',
      '?to=2026-12-01T00:00:00+05:30',
    ]) {
      expectError(await get(owner, `/scheduled-tasks${query}`), 400, 'VALIDATION_ERROR');
    }
  });

  it('an unknown or malformed task ID, or another business’s task → 404', async () => {
    expectError(await get(owner, '/scheduled-tasks/not-a-uuid'), 404, 'NOT_FOUND');
    expectError(await get(owner, `/scheduled-tasks/${randomUUID()}`), 404, 'NOT_FOUND');
    const theirs = await createTask({}, otherBusinessId);
    expectError(await get(owner, `/scheduled-tasks/${theirs}`), 404, 'NOT_FOUND');
    expectError(await get(owner, '/scheduled-tasks', otherBusinessId), 404, 'NOT_FOUND');
    const mine = await createTask();
    expectError(await get(outsider, `/scheduled-tasks/${mine}`, otherBusinessId), 404, 'NOT_FOUND');
  });
});

describe('pause and resume', () => {
  it('an Editor pauses (logged; the queued job can no longer run); a second click → 409; resume queues it again', async () => {
    const runAt = later(2 * HOUR);
    const id = await createTask({ runAt });
    const res = await post(editor, `/scheduled-tasks/${id}/pause`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(scheduledTaskSchema.parse(res.body)).toMatchObject({ status: 'paused' });
    expect((await taskRow(id))?.queueJobId).toBeNull();
    expectError(
      await post(editor, `/scheduled-tasks/${id}/pause`),
      409,
      'CONFLICT',
      'invalid_state',
    );
    const [paused] = await activityOf(id, 'scheduled_task.paused');
    expect(paused).toMatchObject({
      actor: { type: 'user', name: editor.name },
      metadata: { kind: 'test.registry_post', from: 'scheduled' },
    });

    const resumed = await post(owner, `/scheduled-tasks/${id}/resume`);
    expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
    // The time had not passed: it keeps its time.
    expect(scheduledTaskSchema.parse(resumed.body)).toMatchObject({
      status: 'scheduled',
      nextRunAt: iso(runAt),
    });
    const jobs = await jobsOf(id);
    expect(jobs).toHaveLength(2);
    expect(jobs[1]?.runAt).toEqual(runAt);
    expect((await taskRow(id))?.queueJobId).toBe(jobs[1]?.jobId);
    expect(await activityOf(id, 'scheduled_task.resumed')).toHaveLength(1);
    // Only the new job runs the task.
    expect(await deliverAll(id, () => Promise.resolve({ ok: true }))).toBe(1);
  });

  it('resuming a task whose time passed while paused runs it now', async () => {
    const id = await createTask({ runAt: later(HOUR) });
    expect((await post(editor, `/scheduled-tasks/${id}/pause`)).status).toBe(200);
    const start = h.clock.now;
    try {
      h.clock.now = new Date(start.getTime() + 2 * HOUR);
      const res = await post(editor, `/scheduled-tasks/${id}/resume`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(scheduledTaskSchema.parse(res.body)).toMatchObject({
        status: 'scheduled',
        nextRunAt: iso(h.clock.now),
      });
    } finally {
      h.clock.now = start;
    }
  });
});

describe('changes that are not allowed', () => {
  it('a cancelled task cannot be resumed, paused, moved, run or retried (409 invalid_state)', async () => {
    const id = await createTask();
    expect((await post(editor, `/scheduled-tasks/${id}/cancel`)).status).toBe(200);
    for (const [action, body] of [
      ['resume', {}],
      ['pause', {}],
      ['reschedule', { runAt: iso(later(5 * HOUR)) }],
      ['run-now', {}],
      ['retry', {}],
      ['cancel', {}],
    ] as const) {
      const res = await post(editor, `/scheduled-tasks/${id}/${action}`, body);
      expectError(res, 409, 'CONFLICT', 'invalid_state');
      expect((res.body as { error: { details: { status: string } } }).error.details.status).toBe(
        'cancelled',
      );
    }
    expect(await jobsOf(id)).toHaveLength(1);
  });

  it('a scheduled task cannot be resumed or retried; a done one cannot be cancelled', async () => {
    const id = await createTask();
    for (const action of ['resume', 'retry']) {
      expectError(
        await post(editor, `/scheduled-tasks/${id}/${action}`),
        409,
        'CONFLICT',
        'invalid_state',
      );
    }
    expect((await post(editor, `/scheduled-tasks/${id}/run-now`)).status).toBe(200);
    expect(await deliverAll(id, () => Promise.resolve({ ok: true }))).toBe(1);
    expect((await task(id)).status).toBe('done');
    expectError(
      await post(editor, `/scheduled-tasks/${id}/cancel`),
      409,
      'CONFLICT',
      'invalid_state',
    );
  });

  it('a system task can be viewed but not changed (409 system_task)', async () => {
    const id = await createTask({ hidden: true });
    for (const [action, body] of [
      ['pause', {}],
      ['cancel', {}],
      ['reschedule', { runAt: iso(later(5 * HOUR)) }],
      ['run-now', {}],
    ] as const) {
      expectError(
        await post(owner, `/scheduled-tasks/${id}/${action}`, body),
        409,
        'CONFLICT',
        'system_task',
      );
    }
    expect((await task(id)).status).toBe('scheduled');
  });
});

describe('reschedule', () => {
  it('moves the task in the business timezone, replaces the queued run and logs both times', async () => {
    const from = later(2 * HOUR);
    const to = later(5 * HOUR);
    const id = await createTask({ runAt: from });
    // The business moved to another timezone after the task was scheduled.
    const tz = await request(h.app)
      .patch(base())
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ timezone: 'Asia/Dubai' });
    expect(tz.status, JSON.stringify(tz.body)).toBe(200);
    try {
      const res = await post(editor, `/scheduled-tasks/${id}/reschedule`, { runAt: iso(to) });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(scheduledTaskSchema.parse(res.body)).toMatchObject({
        status: 'scheduled',
        runAt: iso(to),
        nextRunAt: iso(to),
        timezone: 'Asia/Dubai',
      });
    } finally {
      await request(h.app)
        .patch(base())
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ timezone: 'Asia/Kolkata' });
    }
    const jobs = await jobsOf(id);
    expect(jobs.map((j) => j.runAt)).toEqual([from, to]);
    expect((await taskRow(id))?.queueJobId).toBe(jobs[1]?.jobId);
    const [entry] = await activityOf(id, 'scheduled_task.rescheduled');
    expect(entry?.metadata).toMatchObject({ runAt: iso(to), previousRunAt: iso(from) });
    expect(await deliverAll(id, () => Promise.resolve({ ok: true }))).toBe(1);
  });

  it('a paused task keeps waiting with its new time; resume queues it then', async () => {
    const id = await createTask();
    expect((await post(editor, `/scheduled-tasks/${id}/pause`)).status).toBe(200);
    const to = later(6 * HOUR);
    const res = await post(editor, `/scheduled-tasks/${id}/reschedule`, { runAt: iso(to) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(scheduledTaskSchema.parse(res.body)).toMatchObject({
      status: 'paused',
      nextRunAt: iso(to),
    });
    expect(await jobsOf(id)).toHaveLength(1);
    expect((await post(editor, `/scheduled-tasks/${id}/resume`)).status).toBe(200);
    expect((await jobsOf(id)).at(-1)?.runAt).toEqual(to);
  });

  it('invalid input → 400 and nothing changes', async () => {
    const runAt = later(2 * HOUR);
    const id = await createTask({ runAt });
    for (const body of [
      {},
      { runAt: 'tomorrow' },
      { runAt: iso(later(-HOUR)) },
      { runAt: iso(h.clock.now) },
      { runAt: '2099-01-01T09:00:00+05:30' },
      // Only a repeating task takes a pattern.
      { runAt: iso(later(5 * HOUR)), pattern: '0 9 * * 1' },
      { runAt: iso(later(5 * HOUR)), extra: true },
    ]) {
      expectError(
        await post(editor, `/scheduled-tasks/${id}/reschedule`, body),
        400,
        'VALIDATION_ERROR',
      );
    }
    for (const action of ['pause', 'resume', 'cancel', 'run-now', 'retry']) {
      expectError(
        await post(editor, `/scheduled-tasks/${id}/${action}`, { extra: 1 }),
        400,
        'VALIDATION_ERROR',
      );
    }
    expect(await task(id)).toMatchObject({ status: 'scheduled', nextRunAt: iso(runAt) });
  });
});

describe('cancel', () => {
  it('from scheduled, paused or failed; nothing runs afterwards', async () => {
    const scheduled = await createTask();
    const paused = await createTask();
    expect((await post(editor, `/scheduled-tasks/${paused}/pause`)).status).toBe(200);
    const failed = await createTask();
    expect((await post(editor, `/scheduled-tasks/${failed}/run-now`)).status).toBe(200);
    await deliverAll(failed, () => Promise.reject(new NotFoundError()));
    expect((await task(failed)).status).toBe('failed');

    for (const id of [scheduled, paused, failed]) {
      const res = await post(editor, `/scheduled-tasks/${id}/cancel`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(scheduledTaskSchema.parse(res.body)).toMatchObject({
        status: 'cancelled',
        nextRunAt: null,
      });
      expect(await activityOf(id, 'scheduled_task.cancelled')).toHaveLength(1);
    }
    expect(await deliverAll(scheduled, () => Promise.resolve({ ok: true }))).toBe(0);
  });
});

describe('run now and retry', () => {
  it('run now queues a run for now; a double click (also at the same moment) runs it once', async () => {
    const id = await createTask({ runAt: later(3 * HOUR) });
    const first = await post(editor, `/scheduled-tasks/${id}/run-now`);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(scheduledTaskSchema.parse(first.body)).toMatchObject({
      status: 'scheduled',
      nextRunAt: iso(h.clock.now),
    });
    const second = await post(editor, `/scheduled-tasks/${id}/run-now`);
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(await jobsOf(id)).toHaveLength(2);
    expect(await activityOf(id, 'scheduled_task.run_now')).toHaveLength(1);
    // The scheduled job and the run-now job are both delivered: the task runs once.
    expect(await deliverAll(id, () => Promise.resolve({ ok: true }))).toBe(1);
    expect(await task(id)).toMatchObject({ status: 'done', lastResult: 'succeeded' });

    const racing = await createTask({ runAt: later(3 * HOUR) });
    const both = await Promise.all([
      post(editor, `/scheduled-tasks/${racing}/run-now`),
      post(admin, `/scheduled-tasks/${racing}/run-now`),
    ]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(await jobsOf(racing)).toHaveLength(2);
    expect(await deliverAll(racing, () => Promise.resolve({ ok: true }))).toBe(1);
  });

  it('retry runs a failed task again; it is logged', async () => {
    const id = await createTask();
    expect((await post(editor, `/scheduled-tasks/${id}/run-now`)).status).toBe(200);
    await deliverAll(id, () => Promise.reject(new NotFoundError()));
    expect(await task(id)).toMatchObject({
      status: 'failed',
      lastResult: 'failed',
      failureReason: 'NOT_FOUND',
    });
    const res = await post(editor, `/scheduled-tasks/${id}/retry`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(scheduledTaskSchema.parse(res.body)).toMatchObject({
      status: 'scheduled',
      nextRunAt: iso(h.clock.now),
    });
    expect(await activityOf(id, 'scheduled_task.retried')).toHaveLength(1);
    expect(await deliverAll(id, () => Promise.resolve({ ok: true }))).toBe(1);
    expect(await task(id)).toMatchObject({ status: 'done', lastResult: 'succeeded' });
  });
});

describe('roles and other businesses', () => {
  const actions = [
    ['pause', {}],
    ['resume', {}],
    ['reschedule', { runAt: '2099-01-01T09:00:00.000Z' }],
    ['cancel', {}],
    ['run-now', {}],
    ['retry', {}],
  ] as const;

  it('a Viewer → 403 on every change, and the task is unchanged', async () => {
    const id = await createTask();
    for (const [action, body] of actions) {
      expectError(
        await post(viewer, `/scheduled-tasks/${id}/${action}`, body),
        403,
        'FORBIDDEN',
        'role_not_allowed',
      );
    }
    expect((await task(id)).status).toBe('scheduled');
    expect(await jobsOf(id)).toHaveLength(1);
  });

  it('another business’s task → 404 on every change, and it is unchanged', async () => {
    const theirs = await createTask({}, otherBusinessId);
    for (const [action, body] of actions) {
      expectError(
        await post(owner, `/scheduled-tasks/${theirs}/${action}`, body),
        404,
        'NOT_FOUND',
      );
      expectError(
        await post(owner, `/scheduled-tasks/${theirs}/${action}`, body, otherBusinessId),
        404,
        'NOT_FOUND',
      );
    }
    const res = await get(outsider, `/scheduled-tasks/${theirs}`, otherBusinessId);
    expect(scheduledTaskSchema.parse(res.body).status).toBe('scheduled');
  });
});

describe('a task that needs approval keeps its approval rules (V1 plan 9.7)', () => {
  it('an Editor’s reschedule waits in the Approvals inbox (202), then applies when approved', async () => {
    const approvalId = await approval();
    const from = later(4 * HOUR);
    const to = later(8 * HOUR);
    const id = await createTask({
      approvalId,
      runAt: from,
      title: 'Publish the Diwali offer post',
    });
    expect((await task(id)).approval).toEqual({ id: approvalId, status: 'approved' });

    const res = await post(editor, `/scheduled-tasks/${id}/reschedule`, { runAt: iso(to) });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const waiting = scheduledTaskSchema.parse(res.body);
    expect(waiting).toMatchObject({ status: 'scheduled', runAt: iso(from), nextRunAt: iso(from) });
    const change = waiting.pendingChange;
    expect(change).toMatchObject({ change: 'reschedule', runAt: iso(to) });
    if (change === null || change === undefined) throw new Error('expected a pending change');
    const inbox = approvalSchema.parse((await get(owner, `/approvals/${change.approvalId}`)).body);
    expect(inbox).toMatchObject({
      actionType: 'scheduled_task.change',
      status: 'pending',
      title: 'Move: Publish the Diwali offer post',
      requestedBy: { type: 'user', name: editor.name },
    });
    expect(await jobsOf(id)).toHaveLength(1);

    // While it waits, nobody can move or run the task again.
    for (const [as, action, body] of [
      [editor, 'reschedule', { runAt: iso(later(9 * HOUR)) }],
      [editor, 'run-now', {}],
      [owner, 'run-now', {}],
    ] as const) {
      expectError(
        await post(as, `/scheduled-tasks/${id}/${action}`, body),
        409,
        'CONFLICT',
        'approval_pending',
      );
    }

    expect((await post(owner, `/approvals/${change.approvalId}/approve`)).status).toBe(200);
    await h.deliverEmails();
    expect(await task(id)).toMatchObject({
      status: 'scheduled',
      runAt: iso(to),
      nextRunAt: iso(to),
      pendingChange: null,
    });
    const [entry] = await activityOf(id, 'scheduled_task.rescheduled');
    expect(entry?.metadata).toMatchObject({ approvalId: change.approvalId, runAt: iso(to) });
    expect((await jobsOf(id)).map((j) => j.runAt)).toEqual([from, to]);
    expect(await deliverAll(id, () => Promise.resolve({ ok: true }))).toBe(1);
  });

  it('an Owner’s or an Admin’s change is self-approved (200) and logged so', async () => {
    const approvalId = await approval();
    const id = await createTask({ approvalId });
    const to = later(7 * HOUR);
    const res = await post(owner, `/scheduled-tasks/${id}/reschedule`, { runAt: iso(to) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(scheduledTaskSchema.parse(res.body)).toMatchObject({
      runAt: iso(to),
      pendingChange: null,
    });
    expect((await activityOf(id, 'scheduled_task.rescheduled'))[0]?.metadata).toMatchObject({
      selfApproved: true,
    });
    const run = await post(admin, `/scheduled-tasks/${id}/run-now`);
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    expect((await activityOf(id, 'scheduled_task.run_now'))[0]?.metadata).toMatchObject({
      selfApproved: true,
    });
  });

  it('a rejected change leaves the task as it was, and the task can be asked again', async () => {
    const approvalId = await approval();
    const runAt = later(4 * HOUR);
    const id = await createTask({ approvalId, runAt });
    const first = await post(editor, `/scheduled-tasks/${id}/run-now`);
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    const pending = scheduledTaskSchema.parse(first.body).pendingChange;
    expect(pending).toMatchObject({ change: 'run_now', runAt: null });
    const rejected = await post(owner, `/approvals/${pending?.approvalId ?? ''}/reject`, {
      note: 'Keep the planned time',
    });
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect(await task(id)).toMatchObject({ nextRunAt: iso(runAt), pendingChange: null });
    const again = await post(editor, `/scheduled-tasks/${id}/run-now`);
    expect(again.status, JSON.stringify(again.body)).toBe(202);
    expect(scheduledTaskSchema.parse(again.body).pendingChange?.approvalId).not.toBe(
      pending?.approvalId,
    );
  });

  it('a change that no longer fits when approved is refused, and the task is unchanged', async () => {
    const approvalId = await approval();
    const id = await createTask({ approvalId });
    const res = await post(editor, `/scheduled-tasks/${id}/reschedule`, {
      runAt: iso(later(9 * HOUR)),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const pendingId = scheduledTaskSchema.parse(res.body).pendingChange?.approvalId ?? '';
    // Stopping work needs no approval.
    expect((await post(editor, `/scheduled-tasks/${id}/cancel`)).status).toBe(200);
    expectError(
      await post(owner, `/approvals/${pendingId}/approve`),
      409,
      'CONFLICT',
      'action_no_longer_allowed',
    );
    expect((await task(id)).status).toBe('cancelled');
  });

  it('while the task’s own approval is pending it cannot be moved or run (409 approval_pending)', async () => {
    const id = await createTask({ approvalId: await approval(false) });
    expect((await task(id)).approval?.status).toBe('pending');
    for (const [action, body] of [
      ['run-now', {}],
      ['reschedule', { runAt: iso(later(9 * HOUR)) }],
    ] as const) {
      expectError(
        await post(owner, `/scheduled-tasks/${id}/${action}`, body),
        409,
        'CONFLICT',
        'approval_pending',
      );
    }
  });

  it('the change action cannot be run through POST …/actions', async () => {
    const id = await createTask({ approvalId: await approval() });
    expectError(
      await post(owner, '/actions', {
        type: 'scheduled_task.change',
        input: {
          taskId: id,
          taskTitle: 'Publish a post',
          change: 'run_now',
          runAt: null,
          pattern: null,
        },
      }),
      400,
      'VALIDATION_ERROR',
    );
    expect(await jobsOf(id)).toHaveLength(1);
  });
});

describe('Idempotency-Key', () => {
  it('a retried run-now with the same key replays the answer', async () => {
    const id = await createTask();
    const key = `run-now-${h.run}`;
    const send = () => post(editor, `/scheduled-tasks/${id}/run-now`).set('Idempotency-Key', key);
    const first = await send();
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const again = await send();
    expect(again.status).toBe(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body).toEqual(first.body);
    expect(await jobsOf(id)).toHaveLength(2);
  });
});
