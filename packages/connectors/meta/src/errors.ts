/**
 * Meta error mapping (Week 2 plan day 13; D23). Meta's error JSON is
 * `{ error: { message, type, code, error_subcode, error_user_title, error_user_msg, fbtrace_id } }`
 * (Graph API "Handling errors" and the Marketing API error reference, read 23 Dec 2026).
 *
 * We keep only the numbers and the trace ID: Meta's message text never leaves this package (it can
 * quote request details), and it is never logged or sent to Sentry.
 */

export const META_ERROR_KINDS = [
  /** The token no longer works: expired, invalidated, or the app was removed. Reconnect. */
  'token_expired',
  /** Meta asked us to slow down (app, user, business use-case or ad account limits). */
  'rate_limited',
  /** A permission or role this call needs is missing. */
  'permission_missing',
  /** The ad account or the person is blocked from advertising. */
  'account_disabled',
  /** Meta is down or did not answer in time: retry later (D9, 503). */
  'unavailable',
  /** Anything else (a bad request, an unknown code). */
  'unknown',
] as const;
export type MetaErrorKind = (typeof META_ERROR_KINDS)[number];

/** Why a token stopped working, in our reconnect-reason words (contracts RECONNECT_REASONS). */
export type MetaTokenProblem = 'token_expired' | 'token_invalid' | 'access_removed';

export interface MetaErrorInfo {
  kind: MetaErrorKind;
  httpStatus: number | null;
  code: number | null;
  subcode: number | null;
  /** Meta's trace ID: safe to log, helps Meta support find the request. */
  fbtraceId: string | null;
  /** Set for `token_expired`. */
  tokenProblem: MetaTokenProblem | null;
  /** Seconds to wait, when Meta or its usage headers say how long. */
  retryAfterSeconds: number | null;
}

export class MetaApiError extends Error {
  readonly info: MetaErrorInfo;

  constructor(info: MetaErrorInfo, options?: { cause?: unknown }) {
    // Only our words and Meta's numbers: never Meta's message text.
    super(
      `Meta call failed: ${info.kind}` +
        (info.code === null ? '' : ` (code ${String(info.code)}`) +
        (info.code !== null && info.subcode !== null ? `, subcode ${String(info.subcode)})` : '') +
        (info.code !== null && info.subcode === null ? ')' : ''),
      options,
    );
    this.name = 'MetaApiError';
    this.info = info;
  }

  get kind(): MetaErrorKind {
    return this.info.kind;
  }
}

/** Token errors: code 190 ("Access token has expired" / invalid OAuth token) and 102 (session). */
const TOKEN_CODES = new Set([102, 190]);
/**
 * Token subcodes (Graph API error handling): 458 app not installed (removed by the person),
 * 459 checkpointed, 460 password changed, 463 expired, 464 unconfirmed user, 467 invalid token,
 * 492 invalid session.
 */
function tokenProblemFor(subcode: number | null): MetaTokenProblem {
  if (subcode === 463) return 'token_expired';
  if (subcode === 458) return 'access_removed';
  return 'token_invalid';
}

/** Rate limits: 4 app, 17 user, 32 Pages, 341 app, 613 custom, 80000–80014 business use case. */
function isRateLimitCode(code: number): boolean {
  return (
    code === 4 ||
    code === 17 ||
    code === 32 ||
    code === 341 ||
    code === 613 ||
    (code >= 80000 && code <= 80014)
  );
}

/** Permission: 3 (API method / capability), 10 (permission denied), 200–299, and 1815694. */
function isPermissionCode(code: number, subcode: number | null): boolean {
  return code === 3 || code === 10 || (code >= 200 && code <= 299) || subcode === 1815694;
}

/**
 * Blocked from advertising: 368 ("temporarily blocked for policies violations"), 1404163 ("no
 * longer allowed to use Facebook Products to advertise"), 1404078 and 2859015 ("temporarily blocked
 * from performing this action"). Meta lists no single "ad account disabled" error code; a disabled
 * account is read from `account_status` instead (ad-account.ts).
 */
const BLOCKED_CODES = new Set([368, 1404163, 1404078, 2859015]);

/** Transient: 1 and 2 ("temporary issue due to downtime"). */
const TRANSIENT_CODES = new Set([1, 2]);

interface RawMetaError {
  code?: unknown;
  error_subcode?: unknown;
  fbtrace_id?: unknown;
  is_transient?: unknown;
}

function asInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/** Classifies Meta's error body (and HTTP status). `body` is whatever JSON Meta returned. */
export function classifyMetaError(
  httpStatus: number | null,
  body: unknown,
  retryAfterSeconds: number | null = null,
): MetaErrorInfo {
  const raw: RawMetaError =
    typeof body === 'object' &&
    body !== null &&
    'error' in body &&
    typeof body.error === 'object' &&
    body.error !== null
      ? body.error
      : {};
  const code = asInt(raw.code);
  const subcode = asInt(raw.error_subcode);
  const fbtraceId =
    typeof raw.fbtrace_id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.fbtrace_id)
      ? raw.fbtrace_id
      : null;
  const base = { httpStatus, code, subcode, fbtraceId, tokenProblem: null, retryAfterSeconds };

  if (code !== null && TOKEN_CODES.has(code)) {
    return { ...base, kind: 'token_expired', tokenProblem: tokenProblemFor(subcode) };
  }
  if (code !== null && isRateLimitCode(code)) return { ...base, kind: 'rate_limited' };
  if (
    code !== null &&
    (BLOCKED_CODES.has(code) || (subcode !== null && BLOCKED_CODES.has(subcode)))
  ) {
    return { ...base, kind: 'account_disabled' };
  }
  if (code !== null && isPermissionCode(code, subcode))
    return { ...base, kind: 'permission_missing' };
  if ((code !== null && TRANSIENT_CODES.has(code)) || raw.is_transient === true) {
    return { ...base, kind: 'unavailable' };
  }
  if (httpStatus !== null && httpStatus >= 500) return { ...base, kind: 'unavailable' };
  if (httpStatus === 429) return { ...base, kind: 'rate_limited' };
  return { ...base, kind: 'unknown' };
}

/** A timeout or network failure (no answer from Meta). */
export function unavailableError(cause: unknown): MetaApiError {
  return new MetaApiError(
    {
      kind: 'unavailable',
      httpStatus: null,
      code: null,
      subcode: null,
      fbtraceId: null,
      tokenProblem: null,
      retryAfterSeconds: null,
    },
    { cause },
  );
}
