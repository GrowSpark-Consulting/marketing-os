import { Writable } from 'node:stream';
import { apiErrorSchema } from '@marketing-os/contracts';
import { createLogger } from '@marketing-os/core';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { ReadinessDependencies } from './routes/health.js';

const ok = () => Promise.resolve();
const down = () => Promise.reject(new Error('connection refused'));

function setup(readiness: ReadinessDependencies = { database: ok, redis: ok }) {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  const logger = createLogger({ level: 'info', destination });
  const app = createApp({
    config: { corsOrigins: ['http://localhost:3000'] },
    logger,
    readiness,
    // These tests never set a business, so the tenant client is never requested.
    database: {
      forBusiness: () => {
        throw new Error('no database in this test');
      },
    },
  });
  return { app, logs: () => lines.join('') };
}

function expectErrorFormat(body: unknown, code: string, requestId: string | undefined) {
  const parsed = apiErrorSchema.parse(body);
  expect(parsed.error.code).toBe(code);
  expect(parsed.error.requestId).toBe(requestId);
  return parsed.error;
}

describe('GET /api/v1/health', () => {
  it('returns 200 { status: ok } with a request ID', async () => {
    const res = await request(setup().app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('does not depend on the database or Redis', async () => {
    const res = await request(setup({ database: down, redis: down }).app).get('/api/v1/health');
    expect(res.status).toBe(200);
  });
});

describe('GET /api/v1/ready', () => {
  it('returns 200 when the database and Redis are reachable', async () => {
    const res = await request(setup().app).get('/api/v1/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'ok', redis: 'ok' } });
  });

  it('returns 503 in the error format when a dependency is down', async () => {
    const res = await request(setup({ database: ok, redis: down }).app).get('/api/v1/ready');
    expect(res.status).toBe(503);
    const error = expectErrorFormat(res.body, 'SERVICE_UNAVAILABLE', res.headers['x-request-id']);
    expect(error.details).toEqual({ checks: { database: 'ok', redis: 'error' } });
  });

  it('treats a hanging dependency as down instead of hanging', async () => {
    const hang = () => new Promise<void>(() => undefined);
    const { app } = setup({ database: hang, redis: ok });
    const res = await request(app).get('/api/v1/ready').timeout(10_000);
    expect(res.status).toBe(503);
    const error = expectErrorFormat(res.body, 'SERVICE_UNAVAILABLE', res.headers['x-request-id']);
    expect(error.details).toEqual({ checks: { database: 'error', redis: 'ok' } });
  }, 10_000);
});

describe('errors', () => {
  it('returns 404 NOT_FOUND in the error format for an unknown route', async () => {
    const res = await request(setup().app).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expectErrorFormat(res.body, 'NOT_FOUND', res.headers['x-request-id']);
  });

  it('returns 404 for paths outside /api/v1', async () => {
    const res = await request(setup().app).get('/');
    expect(res.status).toBe(404);
    expectErrorFormat(res.body, 'NOT_FOUND', res.headers['x-request-id']);
  });

  it('returns 400 VALIDATION_ERROR for malformed JSON', async () => {
    const res = await request(setup().app)
      .post('/api/v1/anything')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expectErrorFormat(res.body, 'VALIDATION_ERROR', res.headers['x-request-id']);
  });

  it('returns 413 VALIDATION_ERROR for a body over 1 MB', async () => {
    const big = JSON.stringify({ text: 'x'.repeat(1024 * 1024 + 1) });
    const res = await request(setup().app)
      .post('/api/v1/anything')
      .set('Content-Type', 'application/json')
      .send(big);
    expect(res.status).toBe(413);
    expectErrorFormat(res.body, 'VALIDATION_ERROR', res.headers['x-request-id']);
  });
});

describe('request ID', () => {
  it('reuses a safe incoming X-Request-Id', async () => {
    const res = await request(setup().app)
      .get('/api/v1/health')
      .set('X-Request-Id', 'trace-abc-12345');
    expect(res.headers['x-request-id']).toBe('trace-abc-12345');
  });

  it('replaces an unsafe incoming X-Request-Id', async () => {
    const res = await request(setup().app)
      .get('/api/v1/health')
      .set('X-Request-Id', 'bad id <script>');
    expect(res.headers['x-request-id']).not.toBe('bad id <script>');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('security headers and CORS', () => {
  it('sets helmet headers and hides X-Powered-By', async () => {
    const res = await request(setup().app).get('/api/v1/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
    // Day 7 security pass: the headers a hosted API must send.
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d{8}/);
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('allows a listed origin and exposes X-Request-Id', async () => {
    const res = await request(setup().app)
      .get('/api/v1/health')
      .set('Origin', 'http://localhost:3000');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(res.headers['access-control-expose-headers']).toContain('X-Request-Id');
  });

  it('does not allow an unlisted origin', async () => {
    const res = await request(setup().app)
      .get('/api/v1/health')
      .set('Origin', 'https://evil.example.com');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('request logging', () => {
  it('logs the request without the Authorization header or cookies', async () => {
    const { app, logs } = setup();
    const token = 'sess_super_secret_token_value_123';
    await request(app)
      .get('/api/v1/ready')
      .set('Authorization', `Bearer ${token}`)
      .set('Cookie', 'session=cookie_secret_value');
    const text = logs();
    expect(text).toContain('/api/v1/ready');
    expect(text).not.toContain(token);
    expect(text).not.toContain('cookie_secret_value');
  });
});
