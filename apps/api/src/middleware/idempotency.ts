/**
 * Idempotency-Key on create and send requests (Week 1 plan day 6; D15; contracts
 * shared/idempotency.ts). Runs after authentication and the permission check, so a replay never
 * shows a response to someone who may not make the request.
 *
 * - No header: the request runs normally.
 * - First use: the key is claimed, the request runs, and a 2xx response (status and JSON body) is
 *   stored for 24 hours before it is sent. Any other response frees the key, so a retry runs again.
 * - Repeat of the same request (method, path, body): the stored response, with
 *   `Idempotent-Replayed: true`. Nothing runs twice.
 * - Same key, different request → 409 CONFLICT `idempotency_key_reused`; same key while the first
 *   request is still running → 409 CONFLICT `idempotency_request_in_progress`.
 *
 * Business routes store keys in `idempotency_keys` (tenant client, per business and user); the
 * user routes that run before any business exists use `user_idempotency_keys` (per user).
 */
import { createHash } from 'node:crypto';
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_REPLAYED_HEADER,
  idempotencyKeySchema,
  type IdempotencyConflictReason,
} from '@marketing-os/contracts';
import { ConflictError, getContext, ValidationError, type Logger } from '@marketing-os/core';
import {
  businessIdempotencyStore,
  type IdempotencyStore,
  type UserIdempotencyStore,
} from '@marketing-os/db';
import type { Request, RequestHandler, Response } from 'express';

/** JSON with object keys sorted, so `{a,b}` and `{b,a}` are the same request. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  // JSON.stringify returns undefined for undefined, functions and symbols, despite its type.
  const text = JSON.stringify(value) as string | undefined;
  return text ?? 'null';
}

export function requestFingerprint(req: Request): string {
  return createHash('sha256')
    .update(`${req.method}\n${req.baseUrl}${req.path}\n${canonical(req.body ?? null)}`)
    .digest('hex');
}

function conflict(reason: IdempotencyConflictReason, message: string): ConflictError {
  return new ConflictError(message, { details: { reason } });
}

/** The JSON body that was sent, or null (no body, or not JSON). */
function sentBody(res: Response, chunk: unknown): unknown {
  if (chunk === undefined || chunk === null) return null;
  const type = String(res.getHeader('Content-Type') ?? '');
  if (!type.includes('json')) return null;
  const text =
    typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : null;
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Stores (2xx) or frees (anything else) the key just before the response goes out. */
function captureResponse(res: Response, store: IdempotencyStore, id: string, logger: Logger) {
  const end = res.end.bind(res) as (...args: unknown[]) => Response;
  let finished = false;
  res.end = ((...args: unknown[]) => {
    if (finished) return end(...args);
    finished = true;
    const status = res.statusCode;
    const chunk = typeof args[0] === 'function' ? undefined : args[0];
    const saving =
      status >= 200 && status < 300
        ? store.complete(id, status, sentBody(res, chunk))
        : store.release(id);
    void saving
      .catch((error: unknown) => {
        // The response still goes out. If it was not stored, a retry after the key's lock (60 s)
        // runs the request again: rare (the database failed just now), and logged.
        logger.warn({ err: error }, 'idempotency key could not be saved');
      })
      .finally(() => {
        end(...args);
      });
    return res;
  }) as Response['end'];
}

function idempotency(
  resolve: () => IdempotencyStore,
  now: () => Date,
  logger: Logger,
): RequestHandler {
  return async (req, res, next) => {
    const raw = req.get(IDEMPOTENCY_KEY_HEADER);
    if (raw === undefined) {
      next();
      return;
    }
    const parsed = idempotencyKeySchema.safeParse(raw);
    if (!parsed.success) {
      throw new ValidationError('The Idempotency-Key header is invalid.', {
        details: {
          issues: [
            {
              path: ['headers', IDEMPOTENCY_KEY_HEADER],
              code: 'invalid_format',
              message: '1–200 characters: letters, digits, ".", "_", "-" or ":".',
            },
          ],
        },
      });
    }
    const store = resolve();
    const claim = await store.claim(parsed.data, requestFingerprint(req), now());
    switch (claim.kind) {
      case 'replay':
        res.setHeader(IDEMPOTENT_REPLAYED_HEADER, 'true');
        if (claim.body === null) res.status(claim.status).end();
        else res.status(claim.status).json(claim.body);
        return;
      case 'mismatch':
        throw conflict(
          'idempotency_key_reused',
          'This Idempotency-Key was already used for a different request.',
        );
      case 'in_progress':
        throw conflict(
          'idempotency_request_in_progress',
          'A request with this Idempotency-Key is still running. Try again in a few seconds.',
        );
      case 'claimed':
        captureResponse(res, store, claim.id, logger);
        next();
        return;
    }
  };
}

/** For business routes (after requireBusiness and requirePermission). */
export function businessIdempotency(now: () => Date, logger: Logger): RequestHandler {
  return idempotency(
    () => {
      const ctx = getContext();
      if (ctx.userId === undefined) throw new Error('Idempotency needs a signed-in user.');
      return businessIdempotencyStore(ctx.db, ctx.requireBusinessId(), ctx.userId);
    },
    now,
    logger,
  );
}

/** For user routes that run before any business exists (after authenticate). */
export function userIdempotency(
  store: UserIdempotencyStore,
  now: () => Date,
  logger: Logger,
): RequestHandler {
  return idempotency(
    () => {
      const userId = getContext().userId;
      if (userId === undefined) throw new Error('Idempotency needs a signed-in user.');
      return store.forUser(userId);
    },
    now,
    logger,
  );
}
