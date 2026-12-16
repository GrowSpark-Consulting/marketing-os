import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { apiErrorSchema, apiListSchema, ERROR_CODES, paginationQuerySchema } from './api.js';

describe('ERROR_CODES', () => {
  it('is exactly the list in CLAUDE.md, D9 and D14 (a new code needs a decision record)', () => {
    expect([...ERROR_CODES]).toEqual([
      'VALIDATION_ERROR',
      'UNAUTHENTICATED',
      'FORBIDDEN',
      'NOT_FOUND',
      'CONFLICT',
      'RATE_LIMITED',
      'INTERNAL',
      'SERVICE_UNAVAILABLE',
      'AI_ALLOWANCE_REACHED',
      'AI_CONFIRM_REQUIRED',
    ]);
  });
});

describe('apiErrorSchema', () => {
  it('accepts the one error format', () => {
    const body = {
      error: { code: 'NOT_FOUND', message: 'Not found.', requestId: 'req-12345678' },
    };
    expect(apiErrorSchema.parse(body)).toEqual(body);
  });

  it('rejects unknown codes and extra fields', () => {
    expect(
      apiErrorSchema.safeParse({ error: { code: 'TEAPOT', message: 'x', requestId: 'r' } }).success,
    ).toBe(false);
    expect(
      apiErrorSchema.safeParse({
        success: false,
        error: { code: 'INTERNAL', message: 'x', requestId: 'r' },
      }).success,
    ).toBe(false);
  });
});

describe('apiListSchema', () => {
  it('describes { data, nextCursor }', () => {
    const schema = apiListSchema(z.object({ id: z.string() }));
    expect(schema.parse({ data: [{ id: 'a' }], nextCursor: null })).toEqual({
      data: [{ id: 'a' }],
      nextCursor: null,
    });
    expect(schema.safeParse({ data: [] }).success).toBe(false);
  });
});

describe('paginationQuerySchema', () => {
  it('defaults limit to 20', () => {
    expect(paginationQuerySchema.parse({})).toEqual({ limit: 20 });
  });

  it('coerces limit from the query string and enforces 1..100', () => {
    expect(paginationQuerySchema.parse({ limit: '50', cursor: 'abc' })).toEqual({
      limit: 50,
      cursor: 'abc',
    });
    expect(paginationQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(paginationQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(paginationQuerySchema.safeParse({ limit: '2.5' }).success).toBe(false);
  });
});
