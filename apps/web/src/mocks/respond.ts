/**
 * Response helpers for the mock API, in the one API format (CLAUDE.md rule 25 and "API
 * conventions"): errors are `{ error: { code, message, details?, requestId } }`, every response has
 * X-Request-Id, and every success body is parsed with its contract schema before it is sent, so a
 * mock can never return what the real API could not.
 */
import {
  apiErrorSchema,
  IDEMPOTENT_REPLAYED_HEADER,
  REQUEST_ID_HEADER,
  type ErrorCode,
} from '@marketing-os/contracts';

type Issue = { path: readonly PropertyKey[]; code: string; message: string };

/** The API's issue code: a contract's custom check names its reason in `params.reason`. */
function issueCode(issue: Issue): string {
  if (issue.code !== 'custom' || !('params' in issue)) return issue.code;
  const params: unknown = issue.params;
  if (typeof params !== 'object' || params === null || !('reason' in params)) return issue.code;
  const reason = params.reason;
  return typeof reason === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(reason) ? reason : issue.code;
}

/** Any contract schema (only parse/safeParse are used, so the web app needs no zod dependency). */
export type ContractSchema<T> = {
  parse(input: unknown): T;
  safeParse(
    input: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: readonly Issue[] } };
};

/** An error the mock API answers with; thrown inside a handler and turned into a response. */
export class MockApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export const unauthenticated = () =>
  new MockApiError(401, 'UNAUTHENTICATED', 'Sign-in is required.');
export const notFound = (message = 'Not found.') => new MockApiError(404, 'NOT_FOUND', message);
export const forbidden = (message: string, reason: string, extra: object = {}) =>
  new MockApiError(403, 'FORBIDDEN', message, { reason, ...extra });
export const conflict = (reason: string, message: string) =>
  new MockApiError(409, 'CONFLICT', message, { reason });

function headers(): Record<string, string> {
  return { [REQUEST_ID_HEADER]: crypto.randomUUID() };
}

/** A JSON body checked against its contract schema. */
export function ok<T>(schema: ContractSchema<T>, body: T, status = 200): Response {
  return Response.json(schema.parse(body), {
    status,
    headers: headers(),
  });
}

/** The stored first response for a repeated Idempotency-Key. */
export function replayResponse(replay: { status: number; body: unknown }): Response {
  return Response.json(replay.body, {
    status: replay.status,
    headers: { ...headers(), [IDEMPOTENT_REPLAYED_HEADER]: 'true' },
  });
}

export function noContent(): Response {
  return new Response(null, { status: 204, headers: headers() });
}

/** The body is checked against the contract's error schema; requestId matches X-Request-Id. */
export function errorResponse(error: MockApiError): Response {
  const requestId = crypto.randomUUID();
  const body = apiErrorSchema.parse({
    error: {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
      requestId,
    },
  });
  return Response.json(body, {
    status: error.status,
    headers: { ...error.headers, [REQUEST_ID_HEADER]: requestId },
  });
}

/** Zod issues in the API's VALIDATION_ERROR shape (apps/api/src/middleware/errors.ts). */
export function validationError(issues: readonly Issue[]): MockApiError {
  return new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
    issues: issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      code: issueCode(issue),
      message: issue.message,
    })),
  });
}

/** Parses `input` with a request schema, or throws the API's 400 VALIDATION_ERROR. */
export function parseInput<T>(schema: ContractSchema<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw validationError(result.error.issues);
  return result.data;
}

/** The JSON body of `request`, or the API's error for a body that is not JSON. */
export async function readBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new MockApiError(400, 'VALIDATION_ERROR', 'The request body is not valid JSON.');
  }
}

/** Runs a handler body and turns a thrown MockApiError (or a bug) into an API error response. */
export async function handle(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof MockApiError) return errorResponse(error);
    // A bug in a mock (for example a body that fails its contract schema): fail loudly.
    console.error('[mock api] handler failed', error);
    return errorResponse(new MockApiError(500, 'INTERNAL', 'Something went wrong.'));
  }
}
