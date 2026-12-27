/**
 * The AI layer against the real PostgreSQL, with the fake provider (Week 1 plan day 5; V1 plan 9.8):
 * usage metering, the allowance (heavy blocked at 100%, lead replies keep running), the heavy-task
 * notice, the invalid-key path (pause + alert), outages, logs without prompts, tenant isolation.
 *
 * The pause flag is one row for the whole deployment, so this file has its own in memory
 * (test-support.ts): other test files on the same database neither see it nor clear it.
 */
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import {
  type AppError,
  createLogger,
  getContext,
  RateLimitedError,
  runWithContext,
  ServiceUnavailableError,
  ValidationError,
  type ErrorReporter,
} from '@marketing-os/core';
import { aiRateLimitedDetailsSchema } from '@marketing-os/contracts';
import { createDatabase, type Database } from '@marketing-os/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  aiPausedSettingSchema,
  BUSINESS_SETTING,
  createAi,
  PLATFORM_SETTING,
  type Ai,
  type AiAllowanceLevelChange,
  type AiPauseEvent,
  type AiRateLimitStore,
} from './ai.js';
import { AiAllowanceReachedError, AiConfirmRequiredError } from './errors.js';
import { createFakeProvider } from './fake-provider.js';
import { withPrivateAiPause } from './test-support.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set. Start Docker (pnpm infra:up) and create .env.`);
  }
  return value;
}

const database: Database = createDatabase({ connectionString: requireEnv('DATABASE_URL') });
/** What the AI layers under test see: the real database, with this file's own pause flag. */
const aiDatabase = withPrivateAiPause(database);
const provider = createFakeProvider();
const chunks: string[] = [];
const logger = createLogger({
  level: 'debug',
  destination: new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk.toString('utf8'));
      callback();
    },
  }),
});
const reports: { error: unknown; tags: Readonly<Record<string, string>> | undefined }[] = [];
const errorReporter: ErrorReporter = {
  enabled: true,
  captureException(error, context) {
    reports.push({ error, tags: context.tags });
  },
  close: () => Promise.resolve(),
};
let pauses = 0;
const ai: Ai = createAi({
  database: aiDatabase,
  provider,
  logger,
  errorReporter,
  onPause: () => {
    pauses += 1;
    return Promise.resolve();
  },
  cacheMs: 0,
});

interface TestBusiness {
  businessId: string;
  userId: string;
}

async function createBusiness(label: string): Promise<TestBusiness> {
  const run = randomUUID().slice(0, 8);
  const user = await database.identity.syncUser({
    provider: 'test',
    providerUserId: `ai-${label}-${run}`,
    email: `ai-${label}.${run}@example.com`,
    name: `Owner ${label}`,
  });
  const business = await database.identity.createBusinessWithOwner(user.id, {
    name: `AI ${label} ${run}`,
    slug: `ai-${label}-${run}`,
  });
  return { businessId: business.id, userId: user.id };
}

/** Runs `fn` as the signed-in Owner of the business. */
function asUser<T>(business: TestBusiness, fn: () => Promise<T>): Promise<T> {
  return runWithContext(
    {
      requestId: `req-${randomUUID()}`,
      actorType: 'user',
      database,
      userId: business.userId,
      businessId: business.businessId,
      role: 'owner',
    },
    fn,
  );
}

/** Runs `fn` as a job of the business (actor ai), for the user who asked for it. */
function asJob<T>(business: TestBusiness, fn: () => Promise<T>): Promise<T> {
  return runWithContext(
    {
      requestId: `job-${randomUUID()}`,
      correlationId: 'corr-ai-test',
      actorType: 'ai',
      database,
      userId: business.userId,
      businessId: business.businessId,
    },
    fn,
  );
}

async function setAllowance(business: TestBusiness, credits: number): Promise<void> {
  await asUser(business, async () => {
    const ctx = getContext();
    await ctx.db.businessSetting.upsert({
      where: {
        businessId_key: { businessId: business.businessId, key: BUSINESS_SETTING.allowance },
      },
      create: { businessId: business.businessId, key: BUSINESS_SETTING.allowance, value: credits },
      update: { value: credits },
    });
  });
}

/** Records `credits` of earlier usage this month (as if calls had been made). */
async function addUsage(business: TestBusiness, task: string, credits: number): Promise<void> {
  await asUser(business, async () => {
    const ctx = getContext();
    await ctx.db.aiUsage.create({
      data: {
        businessId: business.businessId,
        task,
        tier: 'medium',
        provider: 'fake',
        model: 'gpt-6.2-sol',
        estimatedCostMicros: 0,
        credits,
        correlationId: 'seed',
      },
    });
  });
}

let a: TestBusiness;
let b: TestBusiness;

beforeAll(async () => {
  a = await createBusiness('a');
  b = await createBusiness('b');
});
afterEach(async () => {
  provider.reset();
  await aiDatabase.platform.deleteSetting(PLATFORM_SETTING.paused);
});
afterAll(() => database.close());

describe('metering', () => {
  it('records one ai_usage row per call: task, model from data, tokens, cost, credits, IDs', async () => {
    const business = await createBusiness('meter');
    const result = await asJob(business, () =>
      ai.generateText('content.everyday', {
        input: 'Write a post about filter coffee',
        jobId: 'job-1',
      }),
    );
    expect(result.text).toContain('[fake gpt-6.2-sol]');
    expect(result.credits).toBe(10);

    const rows = await asUser(business, async () => {
      return getContext().db.aiUsage.findMany();
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      businessId: business.businessId,
      userId: business.userId,
      task: 'content.everyday',
      tier: 'medium',
      provider: 'fake',
      model: 'gpt-6.2-sol',
      units: 1,
      credits: 10,
      costCurrency: 'USD',
      jobId: 'job-1',
      correlationId: 'corr-ai-test',
    });
    expect(rows[0]?.inputTokens).toBeGreaterThan(0);
    expect(rows[0]?.outputTokens).toBeGreaterThan(0);
    expect(rows[0]?.estimatedCostMicros).toBeGreaterThan(0);
  });

  it('generateJson: structured output, parsed answer, metered like a text call (day 9)', async () => {
    const business = await createBusiness('json');
    const schema = {
      name: 'brain_field_value',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['value'],
        properties: { value: { type: ['string', 'null'] } },
      },
    };
    provider.answerJson({ value: 'Gentle dental care' }, { raw: 'not json' });
    const first = await asJob(business, () =>
      ai.generateJson('brain.write', { input: 'facts', schema, jobId: 'job-json' }),
    );
    expect(first).toEqual({ json: { value: 'Gentle dental care' }, credits: 1 });
    const second = await asJob(business, () =>
      ai.generateJson('brain.scan', { input: 'x', schema }),
    );
    expect(second).toEqual({ json: undefined, credits: 10 });
    expect(provider.calls.map((call) => call.jsonSchemaName)).toEqual([
      'brain_field_value',
      'brain_field_value',
    ]);

    const rows = await asUser(business, () =>
      getContext().db.aiUsage.findMany({ orderBy: { createdAt: 'asc' } }),
    );
    expect(rows.map((row) => [row.task, row.tier, row.credits, row.model])).toEqual([
      ['brain.write', 'light', 1, 'gpt-6.2-sol'],
      ['brain.scan', 'medium', 10, 'gpt-6.2-sol'],
    ]);
  });

  it('charges images per image and uses the business model override', async () => {
    const business = await createBusiness('images');
    const images = await asJob(business, () =>
      ai.generateImage('images.everyday', { prompt: 'A cake', count: 2 }),
    );
    expect(images.images).toHaveLength(2);
    expect(images.credits).toBe(100);

    await asUser(business, async () => {
      await getContext().db.businessSetting.create({
        data: {
          businessId: business.businessId,
          key: BUSINESS_SETTING.modelOverrides,
          value: { 'content.everyday': 'gpt-6.2-astra' },
        },
      });
    });
    await asJob(business, () => ai.generateText('content.everyday', { input: 'Hello' }));
    expect(provider.calls.at(-1)).toMatchObject({ kind: 'text', model: 'gpt-6.2-astra' });
  });

  it('refuses a task used through the wrong function and an unknown task', async () => {
    await expect(
      asJob(a, () => ai.generateText('images.everyday', { input: 'x' })),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
    await expect(asJob(a, () => ai.generateText('content.nope', { input: 'x' }))).rejects.toThrow(
      ValidationError,
    );
    expect(provider.calls).toHaveLength(0);
  });

  it('logs metadata only: never the prompt, instructions or output', async () => {
    const marker = `SECRET-PROMPT-${randomUUID()}`;
    await asJob(a, () =>
      ai.generateText('content.everyday', { input: marker, instructions: `${marker}-instr` }),
    );
    const text = chunks.join('');
    expect(text).toContain('"msg":"ai call"');
    expect(text).toContain('"task":"content.everyday"');
    expect(text).not.toContain(marker);
  });
});

describe('monthly allowance (V1 plan 9.8)', () => {
  it('blocks heavy tasks at 100% but keeps lead replies and medium tasks running', async () => {
    const business = await createBusiness('full');
    await setAllowance(business, 100);
    await addUsage(business, 'content.everyday', 100);

    const blocked = asJob(business, () => ai.generateImage('images.everyday', { prompt: 'x' }));
    await expect(blocked).rejects.toThrow(AiAllowanceReachedError);
    await expect(blocked).rejects.toMatchObject({
      status: 402,
      code: 'AI_ALLOWANCE_REACHED',
      details: {
        reason: 'allowance_reached',
        task: 'images.everyday',
        creditsUsed: 100,
        allowanceCredits: 100,
      },
    });
    expect(provider.calls).toHaveLength(0);

    const reply = await asJob(business, () =>
      ai.generateText('leads.instant_reply', { input: 'Is the shop open?' }),
    );
    expect(reply.credits).toBe(1);
    await expect(
      asJob(business, () => ai.generateText('content.everyday', { input: 'x' })),
    ).resolves.toMatchObject({ credits: 10 });
  });

  it('reports usage in credits with level, by feature and by day (zeros included)', async () => {
    const business = await createBusiness('usage');
    await setAllowance(business, 1000);
    await addUsage(business, 'content.everyday', 600);
    await addUsage(business, 'content.website', 200);
    await addUsage(business, 'content.everyday', 10);

    const usage = await asUser(business, () => ai.usage());
    expect(usage).toMatchObject({
      timezone: 'Asia/Kolkata',
      creditsUsed: 810,
      allowanceCredits: 1000,
      creditsRemaining: 190,
      percentUsed: 81,
      level: 'warning',
      aiPaused: false,
    });
    expect(usage.byFeature).toEqual([
      { task: 'content.everyday', label: expect.any(String) as string, credits: 610 },
      { task: 'content.website', label: expect.any(String) as string, credits: 200 },
    ]);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    expect(usage.byDay.at(-1)).toEqual({ date: today, credits: 810 });
    expect(usage.byDay).toHaveLength(Number(today.slice(8, 10)));
    expect(usage.byDay.slice(0, -1).every((d) => d.credits === 0)).toBe(true);
  });

  it('a new business gets zeros and the platform default allowance', async () => {
    const business = await createBusiness('new');
    const usage = await asUser(business, () => ai.usage());
    expect(usage).toMatchObject({
      creditsUsed: 0,
      allowanceCredits: 100_000,
      percentUsed: 0,
      level: 'ok',
      byFeature: [],
    });
  });
});

describe('estimate, heavy-task notice and "don\'t remind me"', () => {
  it('estimates credits per unit and asks to confirm heavy tasks', async () => {
    const estimate = await asUser(a, () => ai.estimate('content.website', 5));
    expect(estimate).toMatchObject({
      task: 'content.website',
      tier: 'heavy',
      unit: 'page',
      units: 5,
      estimatedCredits: 500,
      requiresConfirmation: true,
      blocked: false,
    });
    const light = await asUser(a, () => ai.estimate('leads.instant_reply'));
    expect(light.requiresConfirmation).toBe(false);
    await expect(asUser(a, () => ai.estimate('content.website', 31))).rejects.toThrow(
      ValidationError,
    );
  });

  it('admit needs confirmation for a heavy task, unless the user muted the notice', async () => {
    const business = await createBusiness('notice');
    const refused = asUser(business, () => ai.admit({ task: 'content.website', units: 2 }));
    await expect(refused).rejects.toThrow(AiConfirmRequiredError);
    await expect(refused).rejects.toMatchObject({
      status: 428,
      details: { reason: 'confirm_required', estimate: { estimatedCredits: 200 } },
    });
    await expect(
      asUser(business, () => ai.admit({ task: 'content.website', units: 2, confirmed: true })),
    ).resolves.toMatchObject({ estimatedCredits: 200 });

    await asUser(business, () => ai.muteReminder('content.website'));
    await asUser(business, () => ai.muteReminder('content.website')); // idempotent
    expect((await asUser(business, () => ai.listReminders())).data).toEqual([
      {
        task: 'content.website',
        taskLabel: expect.any(String) as string,
        createdAt: expect.any(String) as string,
      },
    ]);
    await expect(
      asUser(business, () => ai.admit({ task: 'content.website', units: 2 })),
    ).resolves.toMatchObject({ requiresConfirmation: false });

    await asUser(business, () => ai.unmuteReminder('content.website'));
    expect((await asUser(business, () => ai.listReminders())).data).toEqual([]);
    await expect(asUser(business, () => ai.muteReminder('content.everyday'))).rejects.toThrow(
      ValidationError,
    );
  });

  it('marks a heavy task blocked at 100% and admit refuses it', async () => {
    const business = await createBusiness('blocked');
    await setAllowance(business, 50);
    await addUsage(business, 'content.everyday', 50);
    const estimate = await asUser(business, () => ai.estimate('images.hero'));
    expect(estimate).toMatchObject({ level: 'reached', blocked: true });
    await expect(
      asUser(business, () => ai.admit({ task: 'images.hero', confirmed: true })),
    ).rejects.toThrow(AiAllowanceReachedError);
    // Week 1 exit criterion: over the allowance a heavy task is blocked while a light one still runs.
    await expect(asUser(business, () => ai.admit({ task: 'tasks.small' }))).resolves.toMatchObject({
      tier: 'light',
      level: 'reached',
      blocked: false,
    });
  });

  it('counts the per-user AI rate limit when work is admitted', async () => {
    const overLimit: AiRateLimitStore = {
      hit: () => Promise.resolve({ count: 61, resetMs: 30_000 }),
    };
    const limited = createAi({
      database: aiDatabase,
      provider,
      logger,
      errorReporter,
      rateLimits: overLimit,
    });
    await expect(asUser(a, () => limited.admit({ task: 'ai.test' }))).rejects.toThrow(
      RateLimitedError,
    );
    // The details match the contract; a window about to end still says at least 1 second.
    const almost = createAi({
      database: aiDatabase,
      provider,
      logger,
      errorReporter,
      rateLimits: { hit: () => Promise.resolve({ count: 61, resetMs: 0 }) },
    });
    const error = await asUser(a, () => almost.admit({ task: 'ai.test' })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect(aiRateLimitedDetailsSchema.parse((error as RateLimitedError).details)).toEqual({
      reason: 'ai_user_rate_limit',
      retryAfterSeconds: 1,
    });
  });
});

describe('provider failures', () => {
  it('an outage or rate limit is 503 (the job retries) and AI stays on', async () => {
    provider.failWith('unavailable', 'rate_limit_exceeded', 1);
    const failed = asJob(a, () => ai.generateText('content.everyday', { input: 'x' }));
    await expect(failed).rejects.toThrow(ServiceUnavailableError);
    await expect(failed).rejects.not.toMatchObject({ details: { reason: 'ai_paused' } });
    expect(await ai.isPaused()).toBe(false);
  });

  it('an invalid key pauses AI for everyone, alerts our team and records no usage', async () => {
    const business = await createBusiness('badkey');
    provider.failWith('account', 'invalid_api_key');
    reports.length = 0;
    pauses = 0;

    const failed = asJob(business, () => ai.generateText('content.everyday', { input: 'x' }));
    await expect(failed).rejects.toMatchObject({
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      details: { reason: 'ai_paused' },
    });
    expect(await ai.isPaused()).toBe(true);
    expect(pauses).toBe(1);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.tags).toMatchObject({
      alert: 'ai_account',
      providerCode: 'invalid_api_key',
    });
    // The error that reaches the client says nothing about our key.
    const error = await failed.catch((e: unknown) => e);
    expect((error as AppError).message).toBe('AI is paused, our team has been notified.');

    // While paused, nothing reaches the provider, for any business.
    provider.reset();
    await expect(
      asJob(b, () => ai.generateText('leads.instant_reply', { input: 'x' })),
    ).rejects.toMatchObject({ details: { reason: 'ai_paused' } });
    expect(provider.calls).toHaveLength(0);
    expect((await asUser(b, () => ai.usage())).aiPaused).toBe(true);

    const rows = await asUser(business, async () => {
      return getContext().db.aiUsage.count();
    });
    expect(rows).toBe(0);
  });
});

describe('tenant isolation on ai_usage', () => {
  it("one business never sees another's usage", async () => {
    const one = await createBusiness('iso-one');
    const two = await createBusiness('iso-two');
    await asJob(one, () => ai.generateText('content.everyday', { input: 'x' }));

    const usageTwo = await asUser(two, () => ai.usage());
    expect(usageTwo.creditsUsed).toBe(0);
    expect(usageTwo.byFeature).toEqual([]);
    const rowsTwo = await asUser(two, async () => {
      return getContext().db.aiUsage.findMany();
    });
    expect(rowsTwo).toEqual([]);
    expect((await asUser(one, () => ai.usage())).creditsUsed).toBe(10);
  });
});

describe('event hooks (day 6: activity log and notifications)', () => {
  const levels: AiAllowanceLevelChange[] = [];
  const pausesSeen: { event: AiPauseEvent; businessId: string | undefined }[] = [];
  const withEvents: Ai = createAi({
    database: aiDatabase,
    provider,
    logger,
    errorReporter,
    cacheMs: 0,
    events: {
      onAllowanceLevel: (change) => {
        levels.push(change);
        return Promise.resolve();
      },
      onPaused: (event) => {
        pausesSeen.push({ event, businessId: getContext().businessId });
        return Promise.resolve();
      },
    },
  });

  it('reports the call that crosses 80% and the one that crosses 100%, once each', async () => {
    const business = await createBusiness('levels');
    await setAllowance(business, 100);
    await addUsage(business, 'content.everyday', 65);
    levels.length = 0;
    const call = () =>
      asJob(business, () => withEvents.generateText('content.everyday', { input: 'x' }));
    await call(); // 65 → 75: still ok
    expect(levels).toEqual([]);
    await call(); // 75 → 85: warning
    await call(); // 85 → 95: still warning
    await call(); // 95 → 105: reached
    await call(); // medium tasks keep running at 100%: no new level
    expect(levels.map((l) => [l.level, l.creditsUsed, l.allowanceCredits])).toEqual([
      ['warning', 85, 100],
      ['reached', 105, 100],
    ]);
    expect(levels[0]?.periodStart).toMatch(/Z$/);
  });

  it('a failing hook never fails the paid call; the team is alerted', async () => {
    const business = await createBusiness('hook-fails');
    await setAllowance(business, 10);
    reports.length = 0;
    const failing = createAi({
      database: aiDatabase,
      provider,
      logger,
      errorReporter,
      cacheMs: 0,
      events: { onAllowanceLevel: () => Promise.reject(new Error('notification store down')) },
    });
    await expect(
      asJob(business, () => failing.generateText('content.everyday', { input: 'x' })),
    ).resolves.toMatchObject({ credits: 10 });
    expect(reports.at(-1)?.tags).toMatchObject({
      alert: 'ai_event_failed',
      event: 'allowance_level',
    });
  });

  it('AI paused: the hook runs once, in the business whose call paused it, which is stored', async () => {
    const business = await createBusiness('pause-hook');
    provider.failWith('account', 'insufficient_quota');
    pausesSeen.length = 0;
    await expect(
      asJob(business, () => withEvents.generateText('content.everyday', { input: 'x' })),
    ).rejects.toMatchObject({ details: { reason: 'ai_paused' } });
    // A second business tries while paused: refused before the provider, no second event.
    await expect(
      asJob(b, () => withEvents.generateText('content.everyday', { input: 'x' })),
    ).rejects.toMatchObject({ details: { reason: 'ai_paused' } });
    expect(pausesSeen).toHaveLength(1);
    expect(pausesSeen[0]).toMatchObject({
      businessId: business.businessId,
      event: { providerCode: 'insufficient_quota' },
    });
    expect(
      aiPausedSettingSchema.parse(await aiDatabase.platform.getSetting(PLATFORM_SETTING.paused)),
    ).toMatchObject({ businessId: business.businessId, code: 'insufficient_quota' });
  });
});
