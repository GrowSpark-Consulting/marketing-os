import { Writable } from 'node:stream';
import { apiErrorSchema } from '@marketing-os/contracts';
import { ConflictError, createLogger } from '@marketing-os/core';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ErrorReporter } from '@marketing-os/core';
import { createErrorHandler, notFoundHandler } from './errors.js';
import { requestLogger } from './request-logger.js';

function appThrowing(error: unknown) {
  const lines: string[] = [];
  const captured: { error: unknown; requestId: string | undefined }[] = [];
  const reporter: ErrorReporter = {
    enabled: true,
    captureException: (err, context) => captured.push({ error: err, requestId: context.requestId }),
    close: () => Promise.resolve(),
  };
  const logger = createLogger({
    level: 'info',
    destination: new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString('utf8'));
        callback();
      },
    }),
  });
  const app = express();
  app.use(requestLogger(logger));
  app.get('/boom', () => {
    throw error;
  });
  app.get('/async-boom', async () => {
    await Promise.resolve();
    throw error;
  });
  app.use(notFoundHandler);
  app.use(createErrorHandler(reporter));
  return { app, captured, logs: () => lines.join('') };
}

describe('createErrorHandler', () => {
  it('hides unexpected errors behind INTERNAL, logs them and reports them with the request ID', async () => {
    const { app, captured, logs } = appThrowing(
      new Error('connect ECONNREFUSED postgres://admin:pw@db:5432'),
    );
    const res = await request(app).get('/boom');
    expect(res.status).toBe(500);
    const body = apiErrorSchema.parse(res.body);
    expect(body.error).toEqual({
      code: 'INTERNAL',
      message: 'Something went wrong.',
      requestId: res.headers['x-request-id'],
    });
    expect(JSON.stringify(res.body)).not.toContain('ECONNREFUSED');
    // No stack trace in any environment (day 7 security pass): no file paths or frames.
    expect(res.text).not.toMatch(/\bat\s|\.ts:\d+|node_modules|stack/);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.requestId).toBe(res.headers['x-request-id']);
    expect(logs()).toContain('request failed');
  });

  it('handles rejected promises from async handlers (Express 5)', async () => {
    const { app } = appThrowing(new Error('async failure'));
    const res = await request(app).get('/async-boom');
    expect(res.status).toBe(500);
    expect(apiErrorSchema.parse(res.body).error.code).toBe('INTERNAL');
  });

  it('returns AppErrors as they are, without reporting them', async () => {
    const { app, captured } = appThrowing(new ConflictError('Already exists.'));
    const res = await request(app).get('/boom');
    expect(res.status).toBe(409);
    expect(apiErrorSchema.parse(res.body).error).toMatchObject({
      code: 'CONFLICT',
      message: 'Already exists.',
    });
    expect(captured).toHaveLength(0);
  });

  it('turns a ZodError into VALIDATION_ERROR with issue details', async () => {
    const result = z.object({ name: z.string() }).safeParse({ name: 42 });
    const { app } = appThrowing(result.error);
    const res = await request(app).get('/boom');
    expect(res.status).toBe(400);
    const body = apiErrorSchema.parse(res.body);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details).toEqual({
      issues: [{ path: 'name', code: 'invalid_type', message: expect.any(String) as unknown }],
    });
  });

  it("uses a custom check's params.reason as the issue code", async () => {
    const schema = z.object({ name: z.string() }).superRefine((_value, ctx) => {
      ctx.addIssue({
        code: 'custom',
        path: ['name'],
        message: 'No.',
        params: { reason: 'nope_x' },
      });
      ctx.addIssue({
        code: 'custom',
        path: ['name'],
        message: 'Bad.',
        params: { reason: 'Bad Code' },
      });
    });
    const result = schema.safeParse({ name: 'x' });
    const { app } = appThrowing(result.error);
    const res = await request(app).get('/boom');
    const body = apiErrorSchema.parse(res.body);
    expect(body.error.details).toEqual({
      issues: [
        { path: 'name', code: 'nope_x', message: 'No.' },
        { path: 'name', code: 'custom', message: 'Bad.' },
      ],
    });
  });
});

describe('createErrorHandler: database errors and outages', () => {
  it('a serialization conflict (pg adapter error) is 409 CONFLICT concurrent_change', async () => {
    const conflict = Object.assign(new Error('TransactionWriteConflict'), {
      name: 'DriverAdapterError',
      cause: { kind: 'TransactionWriteConflict', originalCode: '40001' },
    });
    const { app, captured } = appThrowing(conflict);
    const res = await request(app).get('/boom');
    expect(res.status).toBe(409);
    expect(apiErrorSchema.parse(res.body).error).toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'concurrent_change' },
    });
    expect(captured).toHaveLength(0);
  });

  it('a 503 we throw on purpose is not reported; an InternalError we throw is', async () => {
    const { ServiceUnavailableError, InternalError } = await import('@marketing-os/core');
    const outage = appThrowing(new ServiceUnavailableError());
    expect((await request(outage.app).get('/boom')).status).toBe(503);
    expect(outage.captured).toHaveLength(0);
    const bug = appThrowing(new InternalError('Something went wrong.', { cause: new Error('x') }));
    expect((await request(bug.app).get('/boom')).status).toBe(500);
    expect(bug.captured).toHaveLength(1);
  });
});
