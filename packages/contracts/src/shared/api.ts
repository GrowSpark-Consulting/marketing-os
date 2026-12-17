/**
 * The one API format (Week 1 Backend Plan section 5; DEV-A plan section 0, item 6).
 * Errors:       { error: { code, message, details?, requestId } } with the matching HTTP status.
 * Lists:        { data, nextCursor }.
 * Single items: the object itself. There is no `success` wrapper.
 */
import { z } from 'zod';

/**
 * The ten error codes, fixed by decision records: the Week 1 plan's seven, SERVICE_UNAVAILABLE (D9)
 * and the two AI codes (D14 "Error codes"). Anything else is a `details.reason` on one of these
 * (e.g. 503 `ai_paused`, 409 `approval_not_pending`); a new code needs a decision record first.
 */
export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'INTERNAL',
  'SERVICE_UNAVAILABLE',
  'AI_ALLOWANCE_REACHED',
  'AI_CONFIRM_REQUIRED',
] as const;

export const errorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export const apiErrorSchema = z.strictObject({
  error: z.strictObject({
    code: errorCodeSchema,
    message: z.string(),
    details: z.unknown().optional(),
    requestId: z.string(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

/** Builds the schema of a cursor-paginated list of `item`. */
export function apiListSchema<T extends z.ZodType>(item: T) {
  return z.strictObject({
    data: z.array(item),
    nextCursor: z.string().nullable(),
  });
}
export interface ApiList<T> {
  data: T[];
  nextCursor: string | null;
}

/** Cursor pagination query: `?cursor=…&limit=` (default 20, max 100). */
export const paginationQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number<string>().pipe(z.int().min(1).max(100)).default(20),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

/** Request ID response header, present on every response. */
export const REQUEST_ID_HEADER = 'X-Request-Id';
