/**
 * Write with AI (Week 2 plan day 9; D17 item 7): POST …/brain/fields/{fieldKey}/write through the
 * gateway action brain.write_field, the per-field lock, and `draft` on GET …/jobs/{jobId}.
 * The worker side (the draft itself) is tested in apps/worker (jobs/brain/write.integration.test.ts).
 */
import { randomUUID } from 'node:crypto';
import { createLogger, getContext, noopErrorReporter, runWithContext } from '@marketing-os/core';
import { addJob, brainWriteJob, defineJob, startWorkers, type Workers } from '@marketing-os/queue';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('owner');
const editor = h.user('editor');
const viewer = h.user('viewer');
const stranger = h.user('stranger');
let businessId: string;
let otherBusinessId: string;
let workers: Workers | undefined;

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Write with AI')).id;
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  otherBusinessId = (await h.createBusiness(stranger, 'Other business')).id;
});

afterAll(async () => {
  await workers?.close();
  await h.close();
});

const write = (user: TestUser, fieldKey: string, body: unknown = {}, business = businessId) =>
  request(h.app)
    .post(`/api/v1/businesses/${business}/brain/fields/${fieldKey}/write`)
    .set('Authorization', `Bearer ${user.token}`)
    .send(body as object);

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

const activeWrites = (fieldKey: string, business = businessId) =>
  inBusiness(
    () => getContext().db.brainFieldWrite.findMany({ where: { fieldKey, active: true } }),
    business,
  );

describe('POST …/brain/fields/{fieldKey}/write', () => {
  it('queues brain.write for an Editor: 202 { jobId }, the lock row, a payload with IDs only', async () => {
    const res = await write(editor, 'profile.tagline', { instruction: 'shorter' });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const { jobId } = res.body as { jobId: string };
    expect(Object.keys(res.body as object)).toEqual(['jobId']);

    const [lock] = await activeWrites('profile.tagline');
    expect(lock).toMatchObject({ jobId, instruction: 'shorter', active: true });
    const outbox = await inBusiness(() =>
      getContext().db.outboxEvent.findFirst({ where: { jobId } }),
    );
    expect(outbox).toMatchObject({ queue: 'ai', jobName: 'brain.write' });
    expect(outbox?.payload).toEqual({
      businessId,
      correlationId: expect.any(String) as string,
      userId: expect.any(String) as string,
      writeId: lock?.id,
    });
    expect(JSON.stringify(outbox?.payload)).not.toContain('shorter');
    const activity = await inBusiness(() =>
      getContext().db.activityLog.findFirst({
        where: { action: 'action.queued', entityId: jobId },
      }),
    );
    expect(activity?.metadata).toMatchObject({ actionType: 'brain.write_field' });
  });

  it('allows one write per field at a time: 409 ai_write_in_progress with the running jobId', async () => {
    const first = await write(owner, 'profile.description');
    expect(first.status).toBe(202);
    const second = await write(editor, 'profile.description', { instruction: 'more formal' });
    expectError(second, 409, 'CONFLICT', 'ai_write_in_progress');
    expect((second.body as { error: { details: { jobId: string } } }).error.details.jobId).toBe(
      (first.body as { jobId: string }).jobId,
    );
    // Other fields are free.
    expect((await write(owner, 'profile.customers')).status).toBe(202);
    expect(await activeWrites('profile.description')).toHaveLength(1);
  });

  it('takes over a lock whose job is finished or gone', async () => {
    const first = await write(owner, 'profile.offerings');
    const firstJob = (first.body as { jobId: string }).jobId;
    // The relay sent it, and the job no longer exists in BullMQ (completed jobs expire).
    await inBusiness(() =>
      getContext().db.outboxEvent.updateMany({
        where: { jobId: firstJob },
        data: { sentAt: new Date() },
      }),
    );
    const second = await write(owner, 'profile.offerings');
    expect(second.status, JSON.stringify(second.body)).toBe(202);
    const active = await activeWrites('profile.offerings');
    expect(active.map((row) => row.jobId)).toEqual([(second.body as { jobId: string }).jobId]);
  });

  it('refuses invalid input: unknown field 404, field without Write with AI 400, bad body 400', async () => {
    expectError(await write(owner, 'profile.nope'), 404, 'NOT_FOUND');
    const notWritable = await write(owner, 'profile.businessName');
    expectError(notWritable, 400, 'VALIDATION_ERROR');
    expect(JSON.stringify(notWritable.body)).toContain('field_not_ai_writable');
    expectError(await write(owner, 'contact.phone'), 400, 'VALIDATION_ERROR');
    expectError(await write(owner, 'website.platform'), 400, 'VALIDATION_ERROR');
    expectError(
      await write(owner, 'profile.differentiator', { instruction: 'x'.repeat(201) }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await write(owner, 'profile.differentiator', { instruction: 'ok', extra: true }),
      400,
      'VALIDATION_ERROR',
    );
    expect(await activeWrites('profile.differentiator')).toHaveLength(0);
  });

  it('refuses a Viewer (403) and leaves no lock', async () => {
    expectError(await write(viewer, 'tone.wordsToUse'), 403, 'FORBIDDEN');
    expect(await activeWrites('tone.wordsToUse')).toHaveLength(0);
  });

  it("is 404 for another business, and never touches that business's locks", async () => {
    const theirs = await write(stranger, 'tone.wordsToAvoid', {}, otherBusinessId);
    expect(theirs.status).toBe(202);
    expectError(await write(owner, 'tone.wordsToAvoid', {}, otherBusinessId), 404, 'NOT_FOUND');
    expect(await activeWrites('tone.wordsToAvoid', otherBusinessId)).toHaveLength(1);
    expect(await activeWrites('tone.wordsToAvoid')).toHaveLength(0);
  });

  it('replays the same Idempotency-Key without a second job', async () => {
    const key = `key-${randomUUID()}`;
    const first = await write(owner, 'tone.wordsToUse').set('Idempotency-Key', key);
    const again = await write(owner, 'tone.wordsToUse').set('Idempotency-Key', key);
    expect(first.status).toBe(202);
    expect(again.status).toBe(202);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body).toEqual(first.body);
  });
});

describe('GET …/jobs/{jobId} for a brain.write job', () => {
  it('shows `draft` once completed (and null when there was nothing to write)', async () => {
    const draft = {
      fieldKey: 'profile.tagline',
      draftId: randomUUID(),
      value: 'Care close to home',
    };
    const withDraft = randomUUID();
    const nothing = randomUUID();
    workers = startWorkers({
      redisUrl: process.env.REDIS_URL ?? '',
      prefix: `test-api-${h.run}`,
      definitions: [
        defineJob(brainWriteJob, ({ payload }) =>
          Promise.resolve({ draft: payload.writeId === withDraft ? draft : null }),
        ),
      ],
      runtime: {
        database: h.database,
        logger: createLogger({ level: 'silent' }),
        errorReporter: noopErrorReporter,
      },
    });
    const ids: string[] = [];
    for (const writeId of [withDraft, nothing]) {
      const { jobId } = await addJob(h.queues, brainWriteJob, {
        businessId,
        correlationId: 'corr-draft',
        writeId,
      });
      ids.push(jobId);
    }
    const statusOf = async (jobId: string) => {
      for (let i = 0; i < 100; i += 1) {
        const res = await request(h.app)
          .get(`/api/v1/businesses/${businessId}/jobs/${jobId}`)
          .set('Authorization', `Bearer ${viewer.token}`);
        if ((res.body as { state?: string }).state === 'completed') return res.body as object;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('job did not complete');
    };
    expect(await statusOf(ids[0] ?? '')).toMatchObject({
      name: 'brain.write',
      draft,
      result: null,
    });
    expect(await statusOf(ids[1] ?? '')).toMatchObject({ name: 'brain.write', draft: null });
  });
});
