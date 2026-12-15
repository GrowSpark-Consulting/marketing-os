/**
 * 404 handler and error handler: every error leaves in the one format
 * { error: { code, message, details?, requestId } } (CLAUDE.md rule 25).
 */
import {
  AppError,
  InternalError,
  NotFoundError,
  ValidationError,
  toErrorBody,
} from '@marketing-os/core';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { noopErrorReporter, type ErrorReporter } from '../infra/sentry.js';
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

/** Maps known library errors to AppErrors; anything unknown becomes INTERNAL. */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;

  if (error instanceof ZodError) {
    return new ValidationError('The request is invalid.', {
      details: {
        issues: error.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          code: issue.code,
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
    if (!(error instanceof AppError) && appError.status >= 500) {
      // Unexpected error: log and report it (secrets redacted) but never send it to the client.
      // Expected AppErrors are already in pino-http's "request completed/errored" line.
      req.log.error({ err: error }, 'request failed');
      reporter.captureException(error, { requestId });
    }
    const { status, body } = toErrorBody(appError, requestId);
    res.status(status).json(body);
  };
}
