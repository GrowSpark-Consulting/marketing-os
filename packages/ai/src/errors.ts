/**
 * Errors of the AI layer, in the one error format (CLAUDE.md rule 25; contracts shared/ai.ts).
 */
import type { AiEstimate } from '@marketing-os/contracts';
import { AppError, ServiceUnavailableError } from '@marketing-os/core';

/** 402: a heavy task at 100% of the monthly allowance (V1 plan 9.8). Final: never retried. */
export class AiAllowanceReachedError extends AppError {
  constructor(details: {
    task: string;
    creditsUsed: number;
    allowanceCredits: number;
    periodEnd: string;
  }) {
    super(
      'AI_ALLOWANCE_REACHED',
      402,
      "This month's AI allowance is used up. Heavy AI tasks are paused until next month.",
      { details: { reason: 'allowance_reached', ...details } },
    );
  }
}

/** 428: a heavy task needs the user's confirmation after the cost notice. */
export class AiConfirmRequiredError extends AppError {
  constructor(estimate: AiEstimate) {
    super(
      'AI_CONFIRM_REQUIRED',
      428,
      'This AI task uses a large share of credits. Confirm to continue.',
      { details: { reason: 'confirm_required', estimate } },
    );
  }
}

export const AI_PAUSED_MESSAGE = 'AI is paused, our team has been notified.';

/** 503 with reason ai_paused: OpenAI refused our account (limit, credit, key). Retried later. */
export function aiPausedError(cause?: unknown): ServiceUnavailableError {
  return new ServiceUnavailableError(AI_PAUSED_MESSAGE, {
    details: { reason: 'ai_paused' },
    ...(cause === undefined ? {} : { cause }),
  });
}

/**
 * What went wrong at the provider, without its message (it can quote input):
 * - unavailable: rate limit, overload, server error, timeout, network: retry later (503).
 * - account: no credit, spend or usage limit, invalid or revoked key, no permission: pause AI and
 *   alert our team; retrying cannot help until we fix it.
 * - configuration: our request names a model that does not exist (data error): alert the team.
 * - invalid_request: the provider refused the request itself (a bug): 500.
 */
export type AiProviderErrorKind = 'unavailable' | 'account' | 'configuration' | 'invalid_request';

export class AiProviderError extends Error {
  readonly kind: AiProviderErrorKind;
  /** The provider's error code (e.g. insufficient_quota), never its message. */
  readonly providerCode: string | undefined;
  readonly status: number | undefined;

  constructor(
    kind: AiProviderErrorKind,
    options: {
      providerCode?: string | undefined;
      status?: number | undefined;
      cause?: unknown;
    } = {},
  ) {
    super(
      `AI provider error: ${kind}${options.providerCode === undefined ? '' : ` (${options.providerCode})`}`,
      {
        cause: options.cause,
      },
    );
    this.name = 'AiProviderError';
    this.kind = kind;
    this.providerCode = options.providerCode;
    this.status = options.status;
  }
}
