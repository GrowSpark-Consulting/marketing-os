import { describe, expect, it } from 'vitest';
import { aiRateLimitRetryAfter, ApiRequestError, describeError, isAiPaused } from './errors';

const error = (status: number, code: ApiRequestError['code'], details?: unknown) =>
  new ApiRequestError({ status, code, message: code, details, requestId: 'req-1' });

describe('AI errors', () => {
  it('tells AI paused apart from a short outage', () => {
    const paused = error(503, 'SERVICE_UNAVAILABLE', { reason: 'ai_paused' });
    expect(isAiPaused(paused)).toBe(true);
    expect(describeError(paused)).toBe('AI is paused, our team has been notified.');
    expect(isAiPaused(error(503, 'SERVICE_UNAVAILABLE'))).toBe(false);
  });

  it("reads the wait from the user's AI rate limit", () => {
    const limited = error(429, 'RATE_LIMITED', {
      reason: 'ai_user_rate_limit',
      retryAfterSeconds: 90,
    });
    expect(aiRateLimitRetryAfter(limited)).toBe(90);
    expect(describeError(limited)).toBe(
      'You have started a lot of AI requests. Try again in 2 minutes.',
    );
    expect(
      aiRateLimitRetryAfter(error(429, 'RATE_LIMITED', { reason: 'ai_user_rate_limit' })),
    ).toBe(null);
    expect(aiRateLimitRetryAfter(error(429, 'RATE_LIMITED'))).toBeUndefined();
  });

  it('explains the allowance and confirmation errors', () => {
    expect(describeError(error(402, 'AI_ALLOWANCE_REACHED'))).toContain('allowance is used up');
    expect(describeError(error(428, 'AI_CONFIRM_REQUIRED'))).toContain('Confirm the estimate');
  });
});
