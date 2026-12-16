import {
  conflictReasonSchema,
  forbiddenReasonSchema,
  type ConflictReason,
  type ErrorCode,
  type ForbiddenReason,
} from '@marketing-os/contracts';

/** The API's error codes, plus two the client raises itself. */
export type ApiErrorCode = ErrorCode | 'NETWORK_ERROR' | 'INVALID_RESPONSE';

/**
 * A failed API call, in the one error format (CLAUDE.md rule 25). `requestId` matches the API's
 * logs and Sentry, so it is shown to the user on unexpected errors.
 */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details: unknown;
  readonly requestId: string | null;

  constructor(options: {
    status: number;
    code: ApiErrorCode;
    message: string;
    details?: unknown;
    requestId: string | null;
  }) {
    super(options.message);
    this.name = 'ApiRequestError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.requestId = options.requestId;
  }
}

function reasonOf(error: unknown): unknown {
  if (!(error instanceof ApiRequestError)) return undefined;
  const details = error.details;
  if (typeof details !== 'object' || details === null || !('reason' in details)) return undefined;
  return details.reason;
}

/** `details.reason` of a 403, when it is one the client can act on (FORBIDDEN_REASONS). */
export function forbiddenReason(error: unknown): ForbiddenReason | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'FORBIDDEN') return undefined;
  const parsed = forbiddenReasonSchema.safeParse(reasonOf(error));
  return parsed.success ? parsed.data : undefined;
}

/** `details.reason` of a 409 (CONFLICT_REASONS). */
export function conflictReason(error: unknown): ConflictReason | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'CONFLICT') return undefined;
  const parsed = conflictReasonSchema.safeParse(reasonOf(error));
  return parsed.success ? parsed.data : undefined;
}

export function isNotFound(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === 'NOT_FOUND';
}

const CONFLICT_MESSAGES: Record<ConflictReason, string> = {
  last_owner: 'A business needs at least one Owner. Make someone else an Owner first.',
  already_member: 'This person is already a member of the business.',
  invitation_pending: 'This email already has a pending invitation.',
  invitation_expired: 'This invitation has expired. Ask for a new one.',
  invitation_used: 'This invitation has already been used.',
  invitation_revoked: 'This invitation was cancelled. Ask for a new one.',
  concurrent_change: 'Someone else changed this at the same time. Please try again.',
};

const FORBIDDEN_MESSAGES: Record<ForbiddenReason, string> = {
  reauth_required: 'Please confirm it is you to continue.',
  role_not_allowed: 'Your role does not allow this change.',
  email_mismatch: 'This invitation was sent to a different email address.',
};

/** A sentence for a toast or an inline error. Unexpected errors include the request ID. */
export function describeError(error: unknown): string {
  const conflict = conflictReason(error);
  if (conflict) return CONFLICT_MESSAGES[conflict];
  const forbidden = forbiddenReason(error);
  if (forbidden) return FORBIDDEN_MESSAGES[forbidden];
  if (error instanceof ApiRequestError) {
    switch (error.code) {
      case 'UNAUTHENTICATED':
        return 'Your session has ended or your email is not verified. Sign in again to continue.';
      case 'NETWORK_ERROR':
        return 'Cannot reach Marketing OS. Check your connection and try again.';
      case 'RATE_LIMITED':
        return 'Too many requests. Wait a moment and try again.';
      case 'SERVICE_UNAVAILABLE':
        return 'Marketing OS is temporarily unavailable. Please try again shortly.';
      case 'FORBIDDEN':
        return 'You do not have permission to do this.';
      case 'NOT_FOUND':
        return 'This was not found, or you no longer have access to it.';
      case 'VALIDATION_ERROR':
      case 'CONFLICT':
        return error.message;
      default:
        return error.requestId
          ? `Something went wrong. Reference: ${error.requestId}`
          : 'Something went wrong. Please try again.';
    }
  }
  return 'Something went wrong. Please try again.';
}
