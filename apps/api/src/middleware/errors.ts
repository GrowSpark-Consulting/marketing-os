/**
 * 404 handler and error handler: every error leaves in the one format
 * { error: { code, message, details?, requestId } } (CLAUDE.md rule 25).
 */
import {
  AppError,
  ConflictError,
  InternalError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
  toErrorBody,
} from '@marketing-os/core';
import { classifyDatabaseError, isTransactionConflict } from '@marketing-os/db';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { noopErrorReporter, type ErrorReporter } from '@marketing-os/core';
import { requestIdOf } from './request-logger.js';

/** Must be registered after every route. */
export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new NotFoundError('Route not found.'));
};

interface HttpLikeError {
  status: number;
  type?: unknown;
}

function isHttpLikeError(error: unknown): error is HttpLikeError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof error.status === 'number'
  );
}

/**
 * The issue code clients see. A contract's custom check names its reason in `params.reason` (e.g.
 * `field_read_only`, `file_too_large`): that reason is the code, not Zod's generic `custom`.
 */
function issueCode(issue: ZodError['issues'][number]): string {
  if (issue.code === 'custom') {
    const reason: unknown = issue.params?.['reason'];
    if (typeof reason === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(reason)) return reason;
  }
  return issue.code;
}

/** Maps known library errors to AppErrors; anything unknown becomes INTERNAL. */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;

  if (error instanceof ZodError) {
    return new ValidationError('The request is invalid.', {
      details: {
        issues: error.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          code: issueCode(issue),
          message: issue.message,
        })),
      },
    });
  }

  // Errors from express.json() (body-parser), e.g. malformed JSON or a body over the 1 MB limit.
  if (isHttpLikeError(error) && error.status >= 400 && error.status < 500) {
    switch (error.type) {
      case 'entity.parse.failed':
        return new ValidationError('The request body is not valid JSON.');
      case 'entity.too.large':
        return new ValidationError('The request body is too large.', {}, 413);
      case 'encoding.unsupported':
      case 'charset.unsupported':
        return new ValidationError('The request body encoding is not supported.', {}, 415);
      default:
        return new ValidationError('The request body could not be read.', {}, error.status);
    }
  }

  // Database errors (Day 2 TODO): a row that is missing or belongs to another business is 404
  // (rule 4); a unique violation is 409; an unreachable database is 503 (D9).
  switch (classifyDatabaseError(error)) {
    case 'not_found':
      return new NotFoundError('Not found.', { cause: error });
    case 'conflict':
      return new ConflictError(
        isTransactionConflict(error)
          ? 'Another change to the same data happened at the same time. Try again.'
          : 'This already exists.',
        {
          cause: error,
          ...(isTransactionConflict(error) ? { details: { reason: 'concurrent_change' } } : {}),
        },
      );
    case 'unavailable':
      return new ServiceUnavailableError(undefined, { cause: error });
    case undefined:
      break;
  }

  return new InternalError('Something went wrong.', { cause: error });
}

export function createErrorHandler(
  reporter: ErrorReporter = noopErrorReporter,
): ErrorRequestHandler {
  return (error, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const appError = toAppError(error);
    const requestId = requestIdOf(req);
    // Bugs (500, also an InternalError we threw) and outages we did not expect are logged and
    // reported (secrets redacted), never sent to the client. A 503 we threw on purpose and every
    // 4xx are expected: pino-http's "request completed/errored" line already has them.
    if (appError.status >= 500 && !(error instanceof AppError && appError.status === 503)) {
      req.log.error({ err: error }, 'request failed');
      reporter.captureException(error, { requestId });
    }
    const { status, body } = toErrorBody(appError, requestId);
    // A 429 that says when to retry (the AI rate limit) also sets Retry-After, like the API's own
    // limits (auth/rate-limit.ts); so does a 503 when the provider said how long (Meta, day 13).
    const retryAfter = (appError.details as { retryAfterSeconds?: unknown } | undefined)
      ?.retryAfterSeconds;
    if (
      (status === 429 || status === 503) &&
      typeof retryAfter === 'number' &&
      Number.isInteger(retryAfter)
    ) {
      res.setHeader('Retry-After', String(Math.max(1, retryAfter)));
    }
    res.status(status).json(body);
  };
}
