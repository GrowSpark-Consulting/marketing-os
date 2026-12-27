/**
 * The AI test job end to end (Week 1 plan day 5): queue `ai` → worker → AI layer (fake provider) →
 * ai_usage, and the job states the API shows (findJob). Also the invalid-key path as the worker
 * sees it: AI is paused, the `ai` queue stops, and `ai:resume` (clear the flag, resume the queue)
 * lets the waiting job finish.
 *
 * Real PostgreSQL and Redis; its own BullMQ prefix, so it never shares queues with the dev worker,
 * and its own pause flag in memory, because the real one is one row for the whole deployment.
 */
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { createAi, createFakeProvider, PLATFORM_SETTING } from '@marketing-os/ai';
import { withPrivateAiPause } from '@marketing-os/ai/testing';
import { createLogger, noopErrorReporter, runWithContext, getContext } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import {
  addJob,
  aiTestJob,
  createQueues,
  findJob,
  startWorkers,
  type JobSnapshot,
  type Queues,
  type Workers,
} from '@marketing-os/queue';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { aiTestHandler } from './ai-test.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set. Start Docker (pnpm infra:up) and create .env.`);
  }
  return value;
}

const redisUrl = requireEnv('REDIS_URL');
const prefix = `mos-test-ai-${randomUUID().slice(0, 8)}`;
const database = createDatabase({ connectionString: requireEnv('DATABASE_URL') });
const aiDatabase = withPrivateAiPause(database);
const logger = createLogger({
  level: 'silent',
  destination: new Writable({
    write: (_c, _e, cb) => {
      cb();
    },
  }),
});
const provider = createFakeProvider();
let queues: Queues;
let workers: Workers;
let businessId: string;
let userId: string;

async function waitFor<T>(what: string, check: () => Promise<T | undefined>, ms = 20_000) {
  const until = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const stateIs = (jobId: string, state: JobSnapshot['state']) => async () => {
  const job = await findJob(queues, jobId);
  return job?.state === state ? job : undefined;
};

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  const user = await database.identity.syncUser({
    provider: 'test',
    providerUserId: `worker-ai-${run}`,
    email: `worker-ai.${run}@example.com`,
    name: 'Owner',
  });
  const business = await database.identity.createBusinessWithOwner(user.id, {
    name: `Worker AI ${run}`,
    slug: `worker-ai-${run}`,
  });
  businessId = business.id;
  userId = user.id;
  queues = createQueues({
    redisUrl,
    prefix,
    jobOptions: { backoff: { type: 'exponential', delay: 100 } },
  });
  const ai = createAi({
    database: aiDatabase,
    provider,
    logger,
    errorReporter: noopErrorReporter,
    onPause: () => queues.get('ai').pause(),
    cacheMs: 0,
  });
  workers = startWorkers({
    redisUrl,
    prefix,
    definitions: [aiTestHandler(ai)],
    runtime: { database, logger, errorReporter: noopErrorReporter },
  });
});

afterEach(async () => {
  provider.reset();
  await aiDatabase.platform.deleteSetting(PLATFORM_SETTING.paused);
  await queues.get('ai').resume();
});

afterAll(async () => {
  await workers.close();
  for (const name of ['default', 'ai'] as const) await queues.get(name).obliterate({ force: true });
  await queues.close();
  await database.close();
});

const payload = () => ({ businessId, correlationId: `req-${randomUUID()}`, userId });

describe('the ai.test job', () => {
  it('runs on the ai queue, returns the text and records usage with its job ID', async () => {
    const { jobId } = await addJob(queues, aiTestJob, payload());
    const done = await waitFor('completion', stateIs(jobId, 'completed'));
    expect(done).toMatchObject({ name: 'ai.test', queue: 'ai', businessId, attempts: 1 });
    expect(done.returnValue).toEqual({
      text: expect.stringContaining('[fake gpt-6-luna]') as string,
    });
    expect(done.finishedAt).toBeInstanceOf(Date);

    const usage = await runWithContext(
      { requestId: 'check', actorType: 'system', database, businessId },
      () => getContext().db.aiUsage.findMany({ where: { jobId } }),
    );
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ task: 'ai.test', tier: 'light', credits: 1, userId });
  });

  it('retries after an OpenAI outage and then succeeds', async () => {
    provider.failWith('unavailable', 'rate_limit_exceeded', 1);
    const { jobId } = await addJob(queues, aiTestJob, payload());
    const done = await waitFor('completion', stateIs(jobId, 'completed'));
    expect(done.attempts).toBe(2);
  });

  it('an invalid key pauses AI and the ai queue; after ai:resume the job finishes', async () => {
    provider.failWith('account', 'invalid_api_key');
    const { jobId } = await addJob(queues, aiTestJob, payload());
    await waitFor('the pause', async () =>
      (await queues.get('ai').isPaused()) ? true : undefined,
    );
    expect(await aiDatabase.platform.getSetting(PLATFORM_SETTING.paused)).toMatchObject({
      code: 'invalid_api_key',
    });
    // The job waits for a retry instead of failing for good.
    const waiting = await findJob(queues, jobId);
    expect(['retrying', 'queued', 'running']).toContain(waiting?.state);

    // What `pnpm ai:resume` does, once the key is fixed.
    provider.reset();
    await aiDatabase.platform.deleteSetting(PLATFORM_SETTING.paused);
    await queues.get('ai').resume();
    const done = await waitFor('completion', stateIs(jobId, 'completed'));
    expect(done.attempts).toBeGreaterThanOrEqual(2);
  });

  it('shows a failed job with an error code only', async () => {
    provider.failWith('invalid_request', 'invalid_value');
    const { jobId } = await addJob(queues, aiTestJob, payload());
    const failed = await waitFor('failure', stateIs(jobId, 'failed'));
    expect(failed.failureCode).toBe('INTERNAL');
    expect(failed.attempts).toBe(5);
    expect(failed.returnValue).toBeUndefined();
  });

  it('findJob returns nothing for an unknown or invalid ID', async () => {
    expect(await findJob(queues, randomUUID())).toBeUndefined();
    expect(await findJob(queues, 'bad:id')).toBeUndefined();
    expect(await findJob(queues, '12345')).toBeUndefined();
  });
});
