/**
 * Idempotency-Key (Week 1 plan day 6; CLAUDE.md "API conventions"; D15).
 *
 * Accepted (optional) on create and send requests:
 *   POST /api/v1/businesses
 *   POST /api/v1/invitations/accept
 *   POST /api/v1/businesses/{businessId}/invitations
 *   POST /api/v1/businesses/{businessId}/ai/test
 *   POST /api/v1/businesses/{businessId}/actions
 *   POST /api/v1/businesses/{businessId}/approvals/{approvalId}/approve | reject | cancel
 *
 * - Send a new random key (a UUID) per user action, and the same key when retrying that action
 *   (network error, timeout, double click).
 * - A successful (2xx) response is stored for 24 hours: a repeat with the same key and the same
 *   request (method, path, body) gets the stored status and body again, with the header
 *   `Idempotent-Replayed: true`, and nothing runs twice.
 * - The same key with a different request: 409 CONFLICT, `details.reason: idempotency_key_reused`.
 * - The same key while the first request is still running: 409 CONFLICT,
 *   `details.reason: idempotency_request_in_progress`; retry in a few seconds.
 * - An error response is not stored: retrying with the same key runs the request again.
 * - Keys are per user (and per business on business routes): two users never share one.
 */
import { z } from 'zod';

export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
/** Response header on a replayed response. */
export const IDEMPOTENT_REPLAYED_HEADER = 'Idempotent-Replayed';

/** 1–200 characters: letters, digits and `.`, `_`, `-`, `:` (a UUID fits). */
export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);

/** `details.reason` of a 409 CONFLICT from the idempotency check. */
export const IDEMPOTENCY_CONFLICT_REASONS = [
  'idempotency_key_reused',
  'idempotency_request_in_progress',
] as const;
export const idempotencyConflictReasonSchema = z.enum(IDEMPOTENCY_CONFLICT_REASONS);
export type IdempotencyConflictReason = z.infer<typeof idempotencyConflictReasonSchema>;
