import type { AiEstimate, AiUsage } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { toAiPausedStatus, toAiUsage, toHeavyTaskAllowance, toHeavyTaskEstimate } from './adapters';

const usage: AiUsage = {
  periodStart: '2026-11-30T18:30:00.000Z',
  periodEnd: '2026-12-31T18:30:00.000Z',
  timezone: 'Asia/Kolkata',
  creditsUsed: 820,
  allowanceCredits: 1000,
  creditsRemaining: 180,
  percentUsed: 82,
  level: 'warning',
  aiPaused: false,
  byFeature: [{ task: 'content.website', label: 'Website builder', credits: 400 }],
  byDay: [{ date: '2026-12-01', credits: 400 }],
};

const estimate: AiEstimate = {
  task: 'content.website',
  taskLabel: 'Website builder',
  tier: 'heavy',
  unit: 'page',
  units: 3,
  maxUnits: 30,
  estimatedCredits: 300,
  percentOfAllowance: 30,
  creditsUsed: 820,
  allowanceCredits: 1000,
  level: 'warning',
  requiresConfirmation: true,
  blocked: false,
};

describe('AI adapters', () => {
  it('maps usage for the card, ending the period on the last day of the month', () => {
    const card = toAiUsage(usage);
    expect(card.periodEnd).toBe('2026-12-31T18:29:59.999Z');
    expect(card.byFeature).toEqual([
      { feature: 'content.website', label: 'Website builder', credits: 400 },
    ]);
    expect(card.level).toBe('warning');
  });

  it('maps an estimate and the allowance for the heavy-task notice', () => {
    expect(toHeavyTaskEstimate({ ...estimate, blocked: true })).toEqual({
      estimatedCredits: 300,
      percentOfAllowance: 30,
      blocked: true,
    });
    expect(toHeavyTaskAllowance(estimate, usage)).toEqual({
      allowanceCredits: 1000,
      level: 'warning',
    });
    expect(toHeavyTaskAllowance(estimate)).toEqual({ allowanceCredits: null, level: 'warning' });
  });

  it('reads paused from the usage, and from a 503 ai_paused only', () => {
    expect(toAiPausedStatus({ status: 'loading' })).toBe('loading');
    expect(toAiPausedStatus({ status: 'success', data: { ...usage, aiPaused: true } })).toBe(
      'paused',
    );
    expect(toAiPausedStatus({ status: 'success', data: usage })).toBe('active');
    const paused = new ApiRequestError({
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'AI is paused',
      details: { reason: 'ai_paused' },
      requestId: null,
    });
    expect(toAiPausedStatus({ status: 'error', error: paused })).toBe('paused');
    const outage = new ApiRequestError({
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'Down',
      requestId: null,
    });
    expect(toAiPausedStatus({ status: 'error', error: outage })).toBe('unavailable');
  });
});
