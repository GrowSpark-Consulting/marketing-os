/**
 * Error classes and the single error format (CLAUDE.md rule 25):
 *   { error: { code, message, details?, requestId } } with the matching HTTP status.
 *
 * Throw an AppError subclass for expected failures. Anything else becomes a 500 INTERNAL whose
 * message never reveals internals (stack traces, SQL, provider responses).
 */
import type { ApiError, ErrorCode } from '@marketing-os/contracts';

export interface AppErrorOptions {
  details?: unknown;
  cause?: unknown;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;

  constructor(code: ErrorCode, status: number, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    this.details = options.details;
  }
}

export class ValidationError extends AppError {
  constructor(message = 'The request is invalid.', options?: AppErrorOptions, status = 400) {
    super('VALIDATION_ERROR', status, message, options);
  }
}

export class UnauthenticatedError extends AppError {
  constructor(message = 'Sign-in is required.', options?: AppErrorOptions) {
    super('UNAUTHENTICATED', 401, message, options);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to do this.', options?: AppErrorOptions) {
    super('FORBIDDEN', 403, message, options);
  }
}

/** Also used for another business's data: always 404, never 403 (CLAUDE.md rule 4). */
export class NotFoundError extends AppError {
  constructor(message = 'Not found.', options?: AppErrorOptions) {
    super('NOT_FOUND', 404, message, options);
  }
}

export class ConflictError extends AppError {
  constructor(
    message = 'The request conflicts with the current state.',
    options?: AppErrorOptions,
  ) {
    super('CONFLICT', 409, message, options);
  }
}

export class RateLimitedError extends AppError {
  constructor(message = 'Too many requests. Try again later.', options?: AppErrorOptions) {
    super('RATE_LIMITED', 429, message, options);
  }
}

export class InternalError extends AppError {
  constructor(message = 'Something went wrong.', options?: AppErrorOptions) {
    super('INTERNAL', 500, message, options);
  }
}

/**
 * A dependency is temporarily unavailable (database, Redis, OpenAI, Meta, …): 503. The client may
 * retry later. Use INTERNAL for bugs, not for outages (D9).
 */
export class ServiceUnavailableError extends AppError {
  constructor(
    message = 'A required service is temporarily unavailable. Try again shortly.',
    options?: AppErrorOptions,
  ) {
    super('SERVICE_UNAVAILABLE', 503, message, options);
  }
}

/** Builds the response body for `error`. Unknown errors are hidden behind a generic message. */
export function toErrorBody(error: unknown, requestId: string): { status: number; body: ApiError } {
  const appError = error instanceof AppError ? error : new InternalError();
  const body: ApiError = {
    error: {
      code: appError.code,
      message: appError.message,
      requestId,
      ...(appError.details === undefined ? {} : { details: appError.details }),
    },
  };
  return { status: appError.status, body };
}
