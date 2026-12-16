/**
 * /api/v1/ready against the real PostgreSQL and Redis (Docker locally, service containers in CI).
 * These tests fail, rather than skip, when the services are unreachable.
 */
import { Writable } from 'node:stream';
import { apiErrorSchema } from '@marketing-os/contracts';
import { createLogger } from '@marketing-os/core';
import { createDatabaseProbe, type DatabaseProbe } from '@marketing-os/db';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createRedisProbe, type RedisProbe } from './infra/redis.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set. Start Docker (pnpm infra:up) and create .env from .env.example.`,
    );
  }
  return value;
}

const databaseUrl = requireEnv('DATABASE_URL');
const redisUrl = requireEnv('REDIS_URL');

const silentLogger = createLogger({
  level: 'silent',
  destination: new Writable({
    write: (_chunk, _encoding, callback) => {
      callback();
    },
  }),
});

const toClose: (DatabaseProbe | RedisProbe)[] = [];
afterAll(async () => {
  await Promise.all(toClose.map((probe) => probe.close()));
});

function appWith(database: DatabaseProbe, redis: RedisProbe) {
  toClose.push(database, redis);
  return createApp({
    config: { corsOrigins: ['http://localhost:3000'] },
    logger: silentLogger,
    readiness: { database: () => database.check(), redis: () => redis.check() },
    // These tests never set a business, so the tenant client is never requested.
    database: {
      forBusiness: () => {
        throw new Error('no database in this test');
      },
    },
  });
}

/** ioredis connects asynchronously; wait until the probe answers before asserting. */
async function waitUntilReady(probe: RedisProbe): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      await probe.check();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

describe('GET /api/v1/ready (integration)', () => {
  it('returns 200 when the real PostgreSQL and Redis are reachable', async () => {
    const redis = createRedisProbe(redisUrl, silentLogger);
    await waitUntilReady(redis);
    const res = await request(appWith(createDatabaseProbe(databaseUrl), redis)).get(
      '/api/v1/ready',
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'ok', redis: 'ok' } });
  });

  it('returns 503 SERVICE_UNAVAILABLE when Redis is unreachable', async () => {
    const app = appWith(
      createDatabaseProbe(databaseUrl),
      createRedisProbe('redis://127.0.0.1:1', silentLogger, 500),
    );
    const res = await request(app).get('/api/v1/ready');
    expect(res.status).toBe(503);
    const body = apiErrorSchema.parse(res.body);
    expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(body.error.details).toEqual({ checks: { database: 'ok', redis: 'error' } });
  });

  it('returns 503 SERVICE_UNAVAILABLE when PostgreSQL is unreachable', async () => {
    const redis = createRedisProbe(redisUrl, silentLogger);
    await waitUntilReady(redis);
    const app = appWith(
      createDatabaseProbe('postgresql://user:pw@127.0.0.1:1/none', { timeoutMs: 500 }),
      redis,
    );
    const res = await request(app).get('/api/v1/ready');
    expect(res.status).toBe(503);
    const body = apiErrorSchema.parse(res.body);
    expect(body.error.details).toEqual({ checks: { database: 'error', redis: 'ok' } });
  });
});

describe('Redis configuration (integration)', () => {
  it('uses the noeviction memory policy that BullMQ requires', async () => {
    const client = new Redis(redisUrl, { lazyConnect: true });
    try {
      await client.connect();
      const result = await client.config('GET', 'maxmemory-policy');
      expect(result).toEqual(['maxmemory-policy', 'noeviction']);
    } finally {
      client.disconnect();
    }
  });
});
