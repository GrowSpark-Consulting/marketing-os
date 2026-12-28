import { apiErrorSchema, REQUEST_ID_HEADER, type ErrorCode } from '@marketing-os/contracts';
import { waitForMocks } from '@/mocks/ready';
import { ApiRequestError, requestFailedText } from './errors';

/** Any contract schema: only safeParse is used, so the web app needs no direct zod dependency. */
export type Schema<T> = {
  safeParse(input: unknown): { success: true; data: T } | { success: false };
};

/**
 * The input and output types of a contract schema, read from Zod's own type slot so the web app
 * needs no zod dependency for them.
 */
export type InputOf<S extends { _zod: { input: unknown } }> = S['_zod']['input'];
export type OutputOf<S extends { _zod: { output: unknown } }> = S['_zod']['output'];

/** The API origin (platform config, not a secret). Local default: the API dev server. */
export const API_BASE_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000').replace(
  /\/+$/,
  '',
);

/** Returns the current session token, or null when signed out (Clerk's getToken). */
export type GetToken = () => Promise<string | null>;

export type RequestOptions<S extends Schema<unknown> | undefined> = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path below /api/v1, starting with "/". */
  path: string;
  /** An array value repeats the parameter (`?tag=a&tag=b`), as the contracts' list filters read it. */
  query?: Record<string, QueryValue>;
  body?: unknown;
  /** Response schema; undefined for 204 No Content. */
  schema: S;
  /**
   * Sent as Idempotency-Key on create and send requests, so a retried or double-clicked request
   * never creates two records. Reuse the same key when the same action is retried.
   */
  idempotencyKey?: string;
  signal?: AbortSignal;
};

export type QueryValue = string | number | boolean | undefined | readonly (string | number)[];

export type ResponseOf<S extends Schema<unknown> | undefined> =
  S extends Schema<infer T> ? T : undefined;

function buildUrl(path: string, query: RequestOptions<undefined>['query']): string {
  const url = new URL(`${API_BASE_URL}/api/v1${path}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value as readonly (string | number)[]) {
        url.searchParams.append(key, String(item));
      }
    } else {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

/** The nearest error code for a response that is not in our error format. */
export function codeForStatus(status: number): ErrorCode {
  if (status === 401) return 'UNAUTHENTICATED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 429) return 'RATE_LIMITED';
  if (status >= 502 && status <= 504) return 'SERVICE_UNAVAILABLE';
  return 'INTERNAL';
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Calls the API with the session token, and checks the response against the contract schema, so a
 * contract change fails loudly here instead of showing wrong data.
 */
export async function apiRequest<S extends Schema<unknown> | undefined>(
  getToken: GetToken,
  options: RequestOptions<S>,
): Promise<ResponseOf<S>> {
  await waitForMocks();
  const token = await getToken();
  // Every API route needs a session: without a token, fail here instead of sending the request.
  if (!token) {
    throw new ApiRequestError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'You are not signed in.',
      requestId: null,
    });
  }
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
  };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  let response: Response;
  try {
    response = await fetch(buildUrl(options.path, options.query), {
      method: options.method,
      headers,
      body: options.body === undefined ? null : JSON.stringify(options.body),
      credentials: 'omit',
      cache: 'no-store',
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw new ApiRequestError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'The API could not be reached.',
      requestId: null,
    });
  }

  const requestId = response.headers.get(REQUEST_ID_HEADER);
  const payload = await readJson(response);

  if (!response.ok) {
    const parsed = apiErrorSchema.safeParse(payload);
    if (parsed.success) {
      throw new ApiRequestError({
        status: response.status,
        code: parsed.data.error.code,
        message: parsed.data.error.message,
        details: parsed.data.error.details,
        requestId: parsed.data.error.requestId,
      });
    }
    // Not our error format (a proxy or gateway): map the status to the nearest code.
    throw new ApiRequestError({
      status: response.status,
      code: codeForStatus(response.status),
      message: requestFailedText(response.status),
      requestId,
    });
  }

  if (options.schema === undefined) return undefined as ResponseOf<S>;
  const parsed = options.schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiRequestError({
      status: response.status,
      code: 'INVALID_RESPONSE',
      message: 'The API response did not match the contract.',
      requestId,
    });
  }
  return parsed.data as ResponseOf<S>;
}
