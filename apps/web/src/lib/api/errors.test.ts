import { describe, expect, it } from 'vitest';
import {
  aiRateLimitRetryAfter,
  ApiRequestError,
  approvalConflict,
  conflictLimit,
  describeError,
  isAiPaused,
  issueAt,
  moduleConflictReason,
  validationIssues,
} from './errors';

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
    expect(
      aiRateLimitRetryAfter(
        error(429, 'RATE_LIMITED', { reason: 'ai_user_rate_limit', retryAfterSeconds: 0 }),
      ),
    ).toBe(null);
    expect(aiRateLimitRetryAfter(error(429, 'RATE_LIMITED'))).toBeUndefined();
  });

  it('handles approval conflict reasons and unknown conflict reasons generically', () => {
    const expired = error(409, 'CONFLICT', { reason: 'approval_expired', status: 'expired' });
    expect(approvalConflict(expired)).toEqual({ reason: 'approval_expired', status: 'expired' });
    expect(describeError(expired)).toContain('expired');

    const unknown = error(409, 'CONFLICT', { reason: 'future_conflict_reason' });
    expect(approvalConflict(unknown)).toBeUndefined();
    expect(describeError(unknown)).toContain('changed');
  });

  it('explains the allowance and confirmation errors', () => {
    expect(describeError(error(402, 'AI_ALLOWANCE_REACHED'))).toContain('allowance is used up');
    expect(describeError(error(428, 'AI_CONFIRM_REQUIRED'))).toContain('Confirm the estimate');
  });

  it('names the Week 2 conflict reasons (Brain, onboarding, contacts, import and export)', () => {
    const superseded = error(409, 'CONFLICT', { reason: 'draft_superseded' });
    expect(moduleConflictReason(superseded)).toBe('draft_superseded');
    expect(describeError(superseded)).toMatch(/replaced or the field was edited/);
    const missing = error(409, 'CONFLICT', {
      reason: 'required_missing',
      questionIds: ['industry'],
    });
    expect(describeError(missing)).toMatch(/required questions/);
    expect(describeError(error(409, 'CONFLICT', { reason: 'export_expired' }))).toMatch(
      /new export/,
    );
    expect(moduleConflictReason(error(400, 'VALIDATION_ERROR', { reason: 'x' }))).toBeUndefined();
  });

  it('names the Week 6 conflict reasons', () => {
    const paused = error(409, 'CONFLICT', { reason: 'ai_paused_by_owner' });
    expect(describeError(paused)).toBe(
      'AI is paused for this business. An Owner can switch it on again.',
    );
    // Not our own pause, which our team ends.
    expect(isAiPaused(paused)).toBe(false);
    expect(describeError(error(409, 'CONFLICT', { reason: 'domain_taken' }))).toMatch(
      /already used/,
    );
    // The API says what is missing.
    const notReady = new ApiRequestError({
      status: 409,
      code: 'CONFLICT',
      message: 'Choose a template first.',
      details: { reason: 'not_ready' },
      requestId: 'req-1',
    });
    expect(describeError(notReady)).toBe('Choose a template first.');
  });

  it('reads field issues of a validation error and shows the first one', () => {
    const invalid = error(400, 'VALIDATION_ERROR', {
      issues: [
        { path: 'fields.profile.tagline', code: 'too_big', message: 'Keep it under 150.' },
        { path: 'phone', code: 'invalid_phone', message: 'Check the phone number.' },
      ],
    });
    expect(validationIssues(invalid)).toHaveLength(2);
    expect(issueAt(invalid, 'fields')).toBe('Keep it under 150.');
    expect(issueAt(invalid, 'phone')).toBe('Check the phone number.');
    expect(issueAt(invalid, 'email')).toBeUndefined();
    expect(describeError(invalid)).toBe('Keep it under 150.');
    expect(describeError(error(400, 'VALIDATION_ERROR'))).toBe('VALIDATION_ERROR');
    expect(validationIssues(error(404, 'NOT_FOUND'))).toEqual([]);
  });

  it("names a contract check's reason code and the limit of limit_reached", () => {
    const readOnly = error(400, 'VALIDATION_ERROR', {
      issues: [
        {
          path: 'fields.website.platform',
          code: 'field_read_only',
          message: 'This field is filled by the website scan',
        },
      ],
    });
    expect(describeError(readOnly)).toMatch(/website scan and cannot be edited/);
    const limited = error(409, 'CONFLICT', { reason: 'limit_reached', limit: 50 });
    expect(conflictLimit(limited)).toBe(50);
    expect(describeError(limited)).toBe('You can have at most 50 here. Remove one to add another.');
    const noLimit = error(409, 'CONFLICT', { reason: 'limit_reached' });
    expect(conflictLimit(noLimit)).toBeUndefined();
    expect(describeError(noLimit)).toMatch(/most items allowed/);
  });
});
