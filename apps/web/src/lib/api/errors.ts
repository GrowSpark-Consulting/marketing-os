import {
  AI_RATE_LIMITED_REASON,
  aiAllowanceReachedDetailsSchema,
  aiConfirmRequiredDetailsSchema,
  aiPausedDetailsSchema,
  aiRateLimitedDetailsSchema,
  approvalConflictDetailsSchema,
  conflictReasonSchema,
  forbiddenReasonSchema,
  idempotencyConflictReasonSchema,
  type AiEstimate,
  type ApprovalConflictReason,
  type ConflictReason,
  type ErrorCode,
  type ForbiddenReason,
  type IdempotencyConflictReason,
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

/** 409 CONFLICT details from approve, reject or cancel routes. */
export function approvalConflict(error: unknown) {
  if (!(error instanceof ApiRequestError) || error.code !== 'CONFLICT') return undefined;
  const parsed = approvalConflictDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data : undefined;
}

export function idempotencyConflictReason(error: unknown): IdempotencyConflictReason | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'CONFLICT') return undefined;
  const parsed = idempotencyConflictReasonSchema.safeParse(reasonOf(error));
  return parsed.success ? parsed.data : undefined;
}

export function isNotFound(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === 'NOT_FOUND';
}

// ---- AI errors (contracts shared/ai.ts) ------------------------------------------------------------

/** 503 with details.reason `ai_paused`: AI is paused for this deployment, our team is notified. */
export function isAiPaused(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    error.code === 'SERVICE_UNAVAILABLE' &&
    aiPausedDetailsSchema.safeParse(error.details).success
  );
}

/**
 * 429 with details.reason `ai_user_rate_limit`: this user started too many AI requests. Returns the
 * seconds to wait (null when details do not match aiRateLimitedDetailsSchema), or undefined for any
 * other error.
 */
export function aiRateLimitRetryAfter(error: unknown): number | null | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'RATE_LIMITED') return undefined;
  if (reasonOf(error) !== AI_RATE_LIMITED_REASON) return undefined;
  const parsed = aiRateLimitedDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data.retryAfterSeconds : null;
}

/** 402 AI_ALLOWANCE_REACHED: a heavy task at 100% of the monthly allowance. */
export function aiAllowanceReached(error: unknown) {
  if (!(error instanceof ApiRequestError) || error.code !== 'AI_ALLOWANCE_REACHED')
    return undefined;
  const parsed = aiAllowanceReachedDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data : undefined;
}

/** 428 AI_CONFIRM_REQUIRED: the estimate to show in the heavy-task notice before sending again. */
export function aiConfirmEstimate(error: unknown): AiEstimate | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'AI_CONFIRM_REQUIRED') return undefined;
  const parsed = aiConfirmRequiredDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data.estimate : undefined;
}

function waitText(seconds: number | null): string {
  if (seconds === null) return 'in a few minutes';
  if (seconds < 60) return seconds <= 1 ? 'in a second' : `in ${String(seconds)} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? 'in a minute' : `in ${String(minutes)} minutes`;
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

const APPROVAL_CONFLICT_MESSAGES: Record<ApprovalConflictReason, string> = {
  approval_not_pending: 'This approval has already been decided.',
  approval_expired: 'This approval has expired and can no longer be approved.',
  action_no_longer_allowed:
    'This action is no longer allowed. Please reject the approval with a note.',
};

const IDEMPOTENCY_CONFLICT_MESSAGES: Record<IdempotencyConflictReason, string> = {
  idempotency_key_reused: 'This request key was already used for a different action.',
  idempotency_request_in_progress: 'This request is still running. Please wait a moment.',
};

const FORBIDDEN_MESSAGES: Record<ForbiddenReason, string> = {
  reauth_required: 'Please confirm it is you to continue.',
  role_not_allowed: 'Your role does not allow this change.',
  email_mismatch: 'This invitation was sent to a different email address.',
};

/** A sentence for a toast or an inline error. Unexpected errors include the request ID. */
export function describeError(error: unknown): string {
  const approval = approvalConflict(error);
  if (approval) return APPROVAL_CONFLICT_MESSAGES[approval.reason];
  const idempotency = idempotencyConflictReason(error);
  if (idempotency) return IDEMPOTENCY_CONFLICT_MESSAGES[idempotency];
  const conflict = conflictReason(error);
  if (conflict) return CONFLICT_MESSAGES[conflict];
  if (error instanceof ApiRequestError && error.code === 'CONFLICT') {
    return 'This action could not be completed because the item changed. Please refresh and try again.';
  }
  const forbidden = forbiddenReason(error);
  if (forbidden) return FORBIDDEN_MESSAGES[forbidden];
  if (isAiPaused(error)) return 'AI is paused, our team has been notified.';
  const aiRetryAfter = aiRateLimitRetryAfter(error);
  if (aiRetryAfter !== undefined) {
    return `You have started a lot of AI requests. Try again ${waitText(aiRetryAfter)}.`;
  }
  if (error instanceof ApiRequestError) {
    switch (error.code) {
      case 'AI_ALLOWANCE_REACHED':
        return 'Your monthly AI allowance is used up, so heavy AI tasks are paused until it resets.';
      case 'AI_CONFIRM_REQUIRED':
        return 'This AI task uses more credits. Confirm the estimate to continue.';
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
