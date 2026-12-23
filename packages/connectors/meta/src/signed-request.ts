/**
 * Meta's `signed_request` (data-deletion callback docs, read 23 Dec 2026): `<sig>.<payload>`, both
 * base64url. `sig` is HMAC-SHA256 of the encoded payload string, keyed with the app secret; the
 * payload is JSON with `algorithm: "HMAC-SHA256"`, `issued_at`, `user_id` (app-scoped) and,
 * sometimes, `expires`. The comparison is constant-time. Any failure is one answer: null.
 *
 * Meta's docs describe the deauthorise callback only as "pinged" with no payload; we treat it as the
 * same signed request (D23: confirm with the live app) and refuse anything that does not verify.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const payloadSchema = z
  .object({
    algorithm: z.string(),
    user_id: z
      .union([z.string().regex(/^\d{1,32}$/), z.number().int().nonnegative()])
      .transform(String),
    issued_at: z.number().int().nonnegative(),
    expires: z.number().int().nonnegative().optional(),
  })
  .loose();

export interface SignedRequest {
  /** Meta's app-scoped user ID. */
  userId: string;
  issuedAt: number;
}

/** The most we accept, so a huge body never reaches the HMAC or JSON parser. */
export const MAX_SIGNED_REQUEST_LENGTH = 8_192;

const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;

export function parseSignedRequest(
  signedRequest: unknown,
  appSecret: string,
): SignedRequest | null {
  if (typeof signedRequest !== 'string' || signedRequest.length > MAX_SIGNED_REQUEST_LENGTH)
    return null;
  const dot = signedRequest.indexOf('.');
  if (dot <= 0 || dot === signedRequest.length - 1) return null;
  const encodedSig = signedRequest.slice(0, dot);
  const encodedPayload = signedRequest.slice(dot + 1);
  if (!BASE64URL.test(encodedSig) || !BASE64URL.test(encodedPayload)) return null;

  const expected = createHmac('sha256', appSecret).update(encodedPayload).digest();
  const given = Buffer.from(encodedSig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const payload = payloadSchema.safeParse(json);
  if (!payload.success || payload.data.algorithm.toUpperCase() !== 'HMAC-SHA256') return null;
  return { userId: payload.data.user_id, issuedAt: payload.data.issued_at };
}

/** Builds a signed request (tests and the local simulator only). */
export function signRequestForTest(payload: Record<string, unknown>, appSecret: string): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', appSecret).update(encodedPayload).digest('base64url');
  return `${sig}.${encodedPayload}`;
}
