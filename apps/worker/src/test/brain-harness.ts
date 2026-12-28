/**
 * Shared set-up of the day 9 Brain job tests: a real database, the AI layer on the fake provider
 * (blind to the global AI pause), test businesses, a context to read and write as, and runJob
 * without Redis.
 */
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { createAi, createFakeProvider, type Ai } from '@marketing-os/ai';
import { withPrivateAiPause } from '@marketing-os/ai/testing';
import type { ActorType } from '@marketing-os/contracts';
import { createLogger, noopErrorReporter, runWithContext, type Logger } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import { runJob, type JobDefinition, type JobRuntime } from '@marketing-os/queue';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set. Start Docker (pnpm infra:up) and create .env.`);
  }
  return value;
}

export interface TestBusiness {
  businessId: string;
  userId: string;
}

/** `connectionString`: a database of its own (`createTemporaryDatabase`), for a test that writes a lot. */
export function createBrainHarness(label: string, connectionString = requireEnv('DATABASE_URL')) {
  const database = createDatabase({ connectionString });
  const logger: Logger = createLogger({
    level: 'silent',
    destination: new Writable({
      write: (_c, _e, cb) => {
        cb();
      },
    }),
  });
  const runtime: JobRuntime = { database, logger, errorReporter: noopErrorReporter };
  const provider = createFakeProvider();
  const ai: Ai = createAi({
    // Its own pause flag: the real one is one row for the whole deployment.
    database: withPrivateAiPause(database),
    provider,
    logger,
    errorReporter: noopErrorReporter,
    cacheMs: 0,
  });

  async function createBusiness(name: string): Promise<TestBusiness> {
    const run = randomUUID().slice(0, 8);
    const user = await database.identity.syncUser({
      provider: 'test',
      providerUserId: `${label}-${name}-${run}`,
      email: `${label}-${name}.${run}@example.com`,
      name: 'Owner',
    });
    const business = await database.identity.createBusinessWithOwner(user.id, {
      name: `${label} ${name} ${run}`,
      slug: `${label}-${name}-${run}`,
    });
    return { businessId: business.id, userId: user.id };
  }

  /** Runs `fn` in the business's context (a member by default). */
  function as<T>(business: TestBusiness, fn: () => Promise<T>, actorType: ActorType = 'user') {
    return runWithContext(
      {
        requestId: `test-${randomUUID()}`,
        actorType,
        database,
        businessId: business.businessId,
        userId: business.userId,
      },
      fn,
    );
  }

  /** One run of a job (attempt 1 of 5 by default), as the worker would make it. */
  function run<R>(
    definition: JobDefinition,
    data: Record<string, unknown>,
    attempt = { attemptsMade: 0, maxAttempts: 5 },
    id = `job-${randomUUID()}`,
  ): Promise<R> {
    return runJob(
      definition,
      { id, name: definition.type.name, data, ...attempt },
      runtime,
    ) as Promise<R>;
  }

  function base(business: TestBusiness) {
    return {
      businessId: business.businessId,
      correlationId: 'corr-brain',
      userId: business.userId,
    };
  }

  return { database, logger, runtime, provider, ai, createBusiness, as, run, base };
}
