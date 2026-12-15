import { apiErrorSchema } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  RateLimitedError,
  ServiceUnavailableError,
  UnauthenticatedError,
  ValidationError,
  toErrorBody,
} from './errors.js';

describe('error classes', () => {
  it.each([
    [new ValidationError(), 'VALIDATION_ERROR', 400],
    [new UnauthenticatedError(), 'UNAUTHENTICATED', 401],
    [new ForbiddenError(), 'FORBIDDEN', 403],
    [new NotFoundError(), 'NOT_FOUND', 404],
    [new ConflictError(), 'CONFLICT', 409],
    [new RateLimitedError(), 'RATE_LIMITED', 429],
    [new InternalError(), 'INTERNAL', 500],
    [new ServiceUnavailableError(), 'SERVICE_UNAVAILABLE', 503],
  ] as const)('%s has code %s and status %i', (error, code, status) => {
    expect(error).toBeInstanceOf(AppError);
    expect(error.code).toBe(code);
    expect(error.status).toBe(status);
    expect(error.name).toBe(error.constructor.name);
  });
});

describe('toErrorBody', () => {
  it('builds the single error format', () => {
    const { status, body } = toErrorBody(
      new ValidationError('Bad input.', { details: { field: 'name' } }),
      'req-1',
    );
    expect(status).toBe(400);
    expect(body).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Bad input.',
        details: { field: 'name' },
        requestId: 'req-1',
      },
    });
    expect(apiErrorSchema.safeParse(body).success).toBe(true);
  });

  it('omits details when there are none', () => {
    const { body } = toErrorBody(new NotFoundError(), 'req-2');
    expect(body.error).not.toHaveProperty('details');
  });

  it('hides unknown errors behind a generic INTERNAL error', () => {
    const { status, body } = toErrorBody(
      new Error('connect ECONNREFUSED postgres://admin:pw@db'),
      'req-3',
    );
    expect(status).toBe(500);
    expect(body).toEqual({
      error: { code: 'INTERNAL', message: 'Something went wrong.', requestId: 'req-3' },
    });
  });
});
