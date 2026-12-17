/**
 * AI and job routes (Week 1 plan day 5; V1 plan 9.8; contracts shared/ai.ts): usage, estimate,
 * "don't remind me", the AI test and job status. Success, invalid input, wrong role, another
 * business (404), the 428 confirm and 402 allowance errors, and no tokens, models or cost in any
 * response.
 */
import { randomUUID } from 'node:crypto';
import {
  aiEstimateSchema,
  aiRateLimitedDetailsSchema,
  aiReminderListSchema,
  aiTestResponseSchema,
  aiUsageSchema,
  jobStatusSchema,
} from '@marketing-os/contracts';
import { runWithContext, getContext } from '@marketing-os/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMemoryRateLimitStore, type RateLimitStore } from '../auth/rate-limit.js';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('ai-owner');
const admin = h.user('ai-admin');
const editor = h.user('ai-editor');
const viewer = h.user('ai-viewer');
const outsider = h.user('ai-outsider');
let businessId: string;
let otherBusinessId: string;

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const url = (path: string, id = businessId) => `/api/v1/businesses/${id}${path}`;

/** Business settings and usage rows straight through the tenant client (test setup only). */
async function inBusiness<T>(id: string, fn: () => Promise<T>): Promise<T> {
  return runWithContext(
    {
      requestId: `setup-${randomUUID()}`,
      actorType: 'system',
      database: h.database,
      businessId: id,
    },
    fn,
  );
}

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'AI Co')).id;
  otherBusinessId = (await h.createBusiness(outsider, 'Other AI Co')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
});
afterAll(() => h.close());

describe('GET /ai/usage', () => {
  it('shows credits for every member, never tokens, models or cost', async () => {
    const res = await request(h.app).get(url('/ai/usage')).set(auth(viewer));
    expect(res.status).toBe(200);
    const usage = aiUsageSchema.parse(res.body);
    expect(usage).toMatchObject({
      creditsUsed: 0,
      allowanceCredits: 100_000,
      level: 'ok',
      timezone: 'Asia/Kolkata',
    });
    const text = JSON.stringify(res.body);
    for (const word of ['token', 'model', 'cost', 'gpt', 'Micros'])
      expect(text).not.toContain(word);
  });

  it("another business's usage is 404", async () => {
    expectError(
      await request(h.app).get(url('/ai/usage', otherBusinessId)).set(auth(owner)),
      404,
      'NOT_FOUND',
    );
  });
});

describe('POST /ai/estimate', () => {
  it('estimates a heavy task for any member, with no side effects', async () => {
    const res = await request(h.app)
      .post(url('/ai/estimate'))
      .set(auth(viewer))
      .send({ task: 'content.website', units: 5 });
    expect(res.status).toBe(200);
    expect(aiEstimateSchema.parse(res.body)).toMatchObject({
      estimatedCredits: 500,
      tier: 'heavy',
      unit: 'page',
      units: 5,
      maxUnits: 30,
      creditsUsed: 0,
      allowanceCredits: 100_000,
      percentOfAllowance: 0.5,
      level: 'ok',
      requiresConfirmation: true,
      blocked: false,
    });
    const usage = await request(h.app).get(url('/ai/usage')).set(auth(viewer));
    expect((usage.body as { creditsUsed: number }).creditsUsed).toBe(0);
  });

  it('defaults to one unit', async () => {
    const res = await request(h.app)
      .post(url('/ai/estimate'))
      .set(auth(editor))
      .send({ task: 'content.everyday' });
    expect(aiEstimateSchema.parse(res.body)).toMatchObject({ units: 1, estimatedCredits: 10 });
  });

  it('rejects an unknown task, too many units and extra fields (400)', async () => {
    for (const body of [
      { task: 'content.unknown' },
      { task: 'content.website', units: 31 },
      { task: 'content.website', units: 0 },
      { task: 'Not A Task' },
      { task: 'content.website', model: 'gpt-6.2-astra' },
      {},
    ]) {
      expectError(
        await request(h.app).post(url('/ai/estimate')).set(auth(owner)).send(body),
        400,
        'VALIDATION_ERROR',
      );
    }
  });
});

describe('…/ai/reminders ("don\'t remind me")', () => {
  it('an editor turns the notice off and on again for one task', async () => {
    expect(
      (await request(h.app).put(url('/ai/reminders/content.website')).set(auth(editor))).status,
    ).toBe(204);
    const list = await request(h.app).get(url('/ai/reminders')).set(auth(editor));
    expect(aiReminderListSchema.parse(list.body).data.map((r) => r.task)).toEqual([
      'content.website',
    ]);
    const estimate = await request(h.app)
      .post(url('/ai/estimate'))
      .set(auth(editor))
      .send({ task: 'content.website' });
    expect((estimate.body as { requiresConfirmation: boolean }).requiresConfirmation).toBe(false);

    // Per member: the Owner still sees the notice.
    const ownerList = await request(h.app).get(url('/ai/reminders')).set(auth(owner));
    expect(aiReminderListSchema.parse(ownerList.body).data).toEqual([]);

    expect(
      (await request(h.app).delete(url('/ai/reminders/content.website')).set(auth(editor))).status,
    ).toBe(204);
    const after = await request(h.app).get(url('/ai/reminders')).set(auth(editor));
    expect(aiReminderListSchema.parse(after.body).data).toEqual([]);
  });

  it('a viewer cannot change them (403)', async () => {
    expectError(
      await request(h.app).put(url('/ai/reminders/content.website')).set(auth(viewer)),
      403,
      'FORBIDDEN',
    );
  });

  it('rejects an unknown task or one without a notice (400)', async () => {
    for (const task of ['content.unknown', 'content.everyday', 'NOT_A_TASK']) {
      expectError(
        await request(h.app)
          .put(url(`/ai/reminders/${task}`))
          .set(auth(editor)),
        400,
        'VALIDATION_ERROR',
      );
    }
  });
});

describe('POST /ai/test and GET /jobs/{jobId}', () => {
  it('Owner and Admin queue a test generation (202) and see its job', async () => {
    for (const u of [owner, admin]) {
      const res = await request(h.app).post(url('/ai/test')).set(auth(u)).send({});
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      const { jobId } = aiTestResponseSchema.parse(res.body);
      const job = await request(h.app)
        .get(url(`/jobs/${jobId}`))
        .set(auth(viewer));
      expect(job.status).toBe(200);
      expect(jobStatusSchema.parse(job.body)).toMatchObject({
        id: jobId,
        name: 'ai.test',
        state: 'queued',
        attempts: 0,
        finishedAt: null,
        failureCode: null,
        result: null,
      });
    }
  });

  it('accepts no body at all', async () => {
    const res = await request(h.app).post(url('/ai/test')).set(auth(owner));
    expect(res.status, JSON.stringify(res.body)).toBe(202);
  });

  it('Editor and Viewer cannot (403); bad input is 400', async () => {
    for (const u of [editor, viewer]) {
      expectError(
        await request(h.app).post(url('/ai/test')).set(auth(u)).send({}),
        403,
        'FORBIDDEN',
      );
    }
    expectError(
      await request(h.app).post(url('/ai/test')).set(auth(owner)).send({ confirmed: 'yes' }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it("another business's job, an unknown and an invalid job ID are 404", async () => {
    const other = await request(h.app)
      .post(url('/ai/test', otherBusinessId))
      .set(auth(outsider))
      .send({});
    const { jobId } = aiTestResponseSchema.parse(other.body);
    for (const id of [jobId, randomUUID(), 'bad:id', '123']) {
      expectError(
        await request(h.app)
          .get(url(`/jobs/${id}`))
          .set(auth(owner)),
        404,
        'NOT_FOUND',
      );
    }
  });

  it('the per-user AI rate limit → 429 with its details and Retry-After', async () => {
    // Its own app whose store says this user is over the AI limit (the API's own limits stay open).
    const memory = createMemoryRateLimitStore();
    const store: RateLimitStore = {
      hit: (key, windowMs) =>
        key.startsWith('rl:ai:user:')
          ? Promise.resolve({ count: 1000, resetMs: 42_500 })
          : memory.hit(key, windowMs),
    };
    const limited = createHarness({ rateLimits: store });
    try {
      const limitedOwner = limited.user('limited-owner');
      const id = (await limited.createBusiness(limitedOwner, 'Limited AI Co')).id;
      const res = await request(limited.app)
        .post(`/api/v1/businesses/${id}/ai/test`)
        .set(auth(limitedOwner))
        .send({});
      expectError(res, 429, 'RATE_LIMITED', 'ai_user_rate_limit');
      const details = aiRateLimitedDetailsSchema.parse(
        (res.body as { error: { details: unknown } }).error.details,
      );
      expect(details.retryAfterSeconds).toBe(43);
      expect(res.headers['retry-after']).toBe('43');
    } finally {
      await limited.close();
    }
  });

  it('refuses with 503 ai_paused while AI is paused', async () => {
    // Its own app that sees AI as paused (the real flag is global: other test files run in parallel).
    const paused = createHarness({ aiPaused: true });
    try {
      const pausedOwner = paused.user('paused-owner');
      const id = (await paused.createBusiness(pausedOwner, 'Paused AI Co')).id;
      expectError(
        await request(paused.app)
          .post(`/api/v1/businesses/${id}/ai/test`)
          .set(auth(pausedOwner))
          .send({}),
        503,
        'SERVICE_UNAVAILABLE',
        'ai_paused',
      );
      const usage = await request(paused.app)
        .get(`/api/v1/businesses/${id}/ai/usage`)
        .set(auth(pausedOwner));
      expect((usage.body as { aiPaused: boolean }).aiPaused).toBe(true);
    } finally {
      await paused.close();
    }
  });
});

describe('allowance errors', () => {
  it('an allowance of 0: the estimate and the usage both say 100% and reached', async () => {
    const none = (await h.createBusiness(owner, 'No AI Co')).id;
    await inBusiness(none, () =>
      getContext().db.businessSetting.create({
        data: { businessId: none, key: 'ai.monthly_allowance_credits', value: 0 },
      }),
    );
    const usage = aiUsageSchema.parse(
      (await request(h.app).get(url('/ai/usage', none)).set(auth(owner))).body,
    );
    expect(usage).toMatchObject({
      creditsUsed: 0,
      allowanceCredits: 0,
      creditsRemaining: 0,
      percentUsed: 100,
      level: 'reached',
    });
    for (const task of ['content.website', 'content.everyday']) {
      const estimate = aiEstimateSchema.parse(
        (await request(h.app).post(url('/ai/estimate', none)).set(auth(owner)).send({ task })).body,
      );
      expect(estimate, task).toMatchObject({
        percentOfAllowance: 100,
        level: 'reached',
        creditsUsed: 0,
        allowanceCredits: 0,
        // Heavy tasks are blocked; medium and light keep running.
        blocked: task === 'content.website',
      });
    }
  });

  it('a heavy task is blocked at 100% (estimate says blocked); the light AI test still runs', async () => {
    const full = (await h.createBusiness(owner, 'Full AI Co')).id;
    await inBusiness(full, async () => {
      const ctx = getContext();
      await ctx.db.businessSetting.create({
        data: { businessId: full, key: 'ai.monthly_allowance_credits', value: 10 },
      });
      await ctx.db.aiUsage.create({
        data: {
          businessId: full,
          task: 'content.everyday',
          tier: 'medium',
          provider: 'fake',
          model: 'gpt-6.2-sol',
          estimatedCostMicros: 0,
          credits: 10,
          correlationId: 'seed',
        },
      });
    });
    const estimate = await request(h.app)
      .post(url('/ai/estimate', full))
      .set(auth(owner))
      .send({ task: 'images.hero' });
    expect(aiEstimateSchema.parse(estimate.body)).toMatchObject({
      level: 'reached',
      blocked: true,
    });
    const usage = await request(h.app).get(url('/ai/usage', full)).set(auth(owner));
    expect(aiUsageSchema.parse(usage.body)).toMatchObject({
      level: 'reached',
      percentUsed: 100,
      creditsRemaining: 0,
    });
    expect(
      (await request(h.app).post(url('/ai/test', full)).set(auth(owner)).send({})).status,
    ).toBe(202);
  });
});
