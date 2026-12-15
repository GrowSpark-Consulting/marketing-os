import { getContext, type TenantDatabase } from '@marketing-os/core';
import type { TenantClient } from '@marketing-os/db';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { requestContext } from './context.js';
import { requestLogger } from './request-logger.js';
import { createLogger } from '@marketing-os/core';

const A = '01980000-0000-7000-8000-00000000000a';

const database: TenantDatabase = {
  forBusiness: (businessId) => ({ $marker: businessId }) as unknown as TenantClient,
};

function app() {
  const a = express();
  a.use(requestLogger(createLogger({ level: 'silent' })));
  a.use(requestContext(database));
  a.get('/ctx', async (_req, res) => {
    // Across an await, as real handlers do.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const ctx = getContext();
    const before = ctx.businessId ?? null;
    ctx.setBusiness({ businessId: A, role: 'viewer' });
    res.json({
      requestId: ctx.requestId,
      actorType: ctx.actorType,
      before,
      businessId: ctx.businessId,
      db: (ctx.db as unknown as { $marker: string }).$marker,
    });
  });
  return a;
}

describe('requestContext middleware', () => {
  it('runs each request in its own context with the request ID and actor type user', async () => {
    const server = app();
    const [first, second] = await Promise.all([
      request(server).get('/ctx').set('X-Request-Id', 'request-one-1'),
      request(server).get('/ctx').set('X-Request-Id', 'request-two-2'),
    ]);
    expect(first.body).toEqual({
      requestId: 'request-one-1',
      actorType: 'user',
      before: null,
      businessId: A,
      db: A,
    });
    // The second request starts without the business the first one set.
    expect(second.body).toMatchObject({ requestId: 'request-two-2', before: null });
  });
});
