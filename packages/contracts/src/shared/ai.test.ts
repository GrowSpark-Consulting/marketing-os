import { describe, expect, it } from 'vitest';
import {
  aiAllowanceReachedDetailsSchema,
  aiConfirmRequiredDetailsSchema,
  aiEstimateRequestSchema,
  aiEstimateSchema,
  aiRateLimitedDetailsSchema,
  aiTaskNameSchema,
  aiUsageSchema,
  jobStatusSchema,
} from './ai.js';

const estimate = {
  task: 'content.website',
  taskLabel: 'Website builder',
  tier: 'heavy',
  unit: 'page',
  units: 5,
  maxUnits: 30,
  estimatedCredits: 500,
  percentOfAllowance: 0.5,
  creditsUsed: 1200,
  allowanceCredits: 100_000,
  level: 'ok',
  requiresConfirmation: true,
  blocked: false,
} as const;

describe('AI contracts (Dev B: usage card, heavy-task notice)', () => {
  it('accepts dotted task names only', () => {
    expect(aiTaskNameSchema.safeParse('content.website').success).toBe(true);
    for (const bad of ['content', 'Content.Website', 'content..x', 'content.web-site', '']) {
      expect(aiTaskNameSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('defaults the estimate to one unit and refuses extra fields such as a model', () => {
    expect(aiEstimateRequestSchema.parse({ task: 'content.blog' })).toEqual({
      task: 'content.blog',
      units: 1,
    });
    expect(aiEstimateRequestSchema.safeParse({ task: 'content.blog', model: 'x' }).success).toBe(
      false,
    );
    expect(aiEstimateRequestSchema.safeParse({ task: 'content.blog', units: 1.5 }).success).toBe(
      false,
    );
  });

  it('usage and estimate responses carry credits only (strict: no tokens or cost)', () => {
    const usage = {
      periodStart: '2026-11-30T18:30:00.000Z',
      periodEnd: '2026-12-31T18:30:00.000Z',
      timezone: 'Asia/Kolkata',
      creditsUsed: 810,
      allowanceCredits: 1000,
      creditsRemaining: 190,
      percentUsed: 81,
      level: 'warning',
      aiPaused: false,
      byFeature: [{ task: 'content.everyday', label: 'Everyday content', credits: 810 }],
      byDay: [{ date: '2026-12-01', credits: 810 }],
    };
    expect(aiUsageSchema.parse(usage)).toEqual(usage);
    expect(aiUsageSchema.safeParse({ ...usage, inputTokens: 5 }).success).toBe(false);
    expect(aiEstimateSchema.parse(estimate)).toEqual(estimate);
    expect(aiEstimateSchema.safeParse({ ...estimate, model: 'gpt' }).success).toBe(false);
  });

  it('describes the 429 details of the AI rate limit', () => {
    const details = { reason: 'ai_user_rate_limit', retryAfterSeconds: 30 };
    expect(aiRateLimitedDetailsSchema.parse(details)).toEqual(details);
    for (const bad of [
      { ...details, retryAfterSeconds: 0 },
      { ...details, retryAfterSeconds: 1.5 },
      { ...details, reason: 'rate_limited' },
      { reason: 'ai_user_rate_limit' },
    ]) {
      expect(aiRateLimitedDetailsSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('the estimate carries the task limit and the allowance (Dev B request)', () => {
    // Optional until the web app's mocks send them; the API always does (ai.integration.test.ts).
    const { maxUnits: _maxUnits, ...withoutMax } = estimate;
    expect(aiEstimateSchema.parse(withoutMax)).toEqual(withoutMax);
    expect(aiEstimateSchema.safeParse({ ...estimate, maxUnits: 0 }).success).toBe(false);
    expect(aiEstimateSchema.safeParse({ ...estimate, allowanceCredits: -1 }).success).toBe(false);
  });

  it('describes the 428 and 402 error details', () => {
    expect(
      aiConfirmRequiredDetailsSchema.parse({ reason: 'confirm_required', estimate }),
    ).toBeTruthy();
    expect(
      aiAllowanceReachedDetailsSchema.parse({
        reason: 'allowance_reached',
        task: 'images.hero',
        creditsUsed: 100_000,
        allowanceCredits: 100_000,
        periodEnd: '2026-12-31T18:30:00.000Z',
      }),
    ).toBeTruthy();
  });

  it('shows a job with a state, an error code and no message', () => {
    const job = {
      id: '0193b8a0-0000-7000-8000-000000000000',
      name: 'ai.test',
      state: 'failed',
      attempts: 5,
      createdAt: '2026-12-16T10:00:00.000Z',
      finishedAt: '2026-12-16T10:01:00.000Z',
      failureCode: 'SERVICE_UNAVAILABLE',
      result: null,
    };
    expect(jobStatusSchema.parse(job)).toEqual(job);
    expect(jobStatusSchema.safeParse({ ...job, failedReason: 'boom' }).success).toBe(false);
  });
});
