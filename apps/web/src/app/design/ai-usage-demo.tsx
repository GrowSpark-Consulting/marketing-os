'use client';

import { useState } from 'react';
import { AiUsageCard, type AiUsage, type AiUsageDay } from '@/components/ai';
import { Button } from '@/components/ui/button';
import { ApiRequestError } from '@/lib/api/errors';
import type { DataState } from '@/lib/api/hooks';

// SAMPLE DATA for design review only. Not real usage, not an API response shape, and not used
// outside /design. The real card gets its data from Dev A's AI usage endpoint once it exists.

const LOCALE = 'en-IN';
const TIMEZONE = 'Asia/Kolkata';
// December 2026 in Asia/Kolkata, as UTC timestamps.
const PERIOD = { periodStart: '2026-11-30T18:30:00.000Z', periodEnd: '2026-12-31T18:29:59.999Z' };
const ALLOWANCE = 10_000;

/** Spreads `total` over 16 days with a fixed, made-up shape (sums exactly to `total`). */
function sampleDays(total: number): AiUsageDay[] {
  const weights = [2, 5, 3, 0, 1, 6, 8, 4, 2, 7, 9, 12, 5, 3, 6, 4];
  const sum = weights.reduce((a, b) => a + b, 0);
  const credits = weights.map((w) => Math.round((total * w) / sum));
  credits[credits.length - 1] = (credits.at(-1) ?? 0) + total - credits.reduce((a, b) => a + b, 0);
  return credits.map((value, index) => ({
    date: `2026-12-${String(index + 1).padStart(2, '0')}`,
    credits: value,
  }));
}

function sampleUsage(used: number, level: AiUsage['level']): AiUsage {
  const shares = [0.46, 0.24, 0.14, 0.1];
  const parts = shares.map((s) => Math.round(used * s));
  return {
    ...PERIOD,
    creditsUsed: used,
    allowanceCredits: ALLOWANCE,
    percentUsed: (used / ALLOWANCE) * 100,
    creditsRemaining: Math.max(ALLOWANCE - used, 0),
    level,
    byFeature: [
      { feature: 'sample.website', label: 'Sample feature A', credits: parts[0] ?? 0 },
      { feature: 'sample.posts', label: 'Sample feature B', credits: parts[1] ?? 0 },
      { feature: 'sample.blog', label: 'Sample feature C', credits: parts[2] ?? 0 },
      { feature: 'sample.ads', label: 'Sample feature D', credits: parts[3] ?? 0 },
      {
        feature: 'sample.other',
        label: 'Sample feature E',
        credits: used - parts.reduce((a, b) => a + b, 0),
      },
    ],
    byDay: sampleDays(used),
  };
}

const SCENARIOS = {
  ok: { label: 'Within allowance', state: success(sampleUsage(4_120, 'ok')) },
  warning: { label: 'Warning (82%)', state: success(sampleUsage(8_240, 'warning')) },
  over: { label: 'Above 100%', state: success(sampleUsage(13_420, 'reached')) },
  empty: {
    label: 'Empty',
    state: success({
      ...PERIOD,
      creditsUsed: 0,
      allowanceCredits: ALLOWANCE,
      percentUsed: 0,
      creditsRemaining: ALLOWANCE,
      level: 'ok',
      byFeature: [],
      byDay: [],
    }),
  },
  missing: {
    label: 'Missing values',
    state: success({
      periodStart: null,
      periodEnd: 'not a date',
      creditsUsed: 2_310,
      allowanceCredits: null,
      percentUsed: Number.NaN,
      creditsRemaining: null,
      level: null,
      byFeature: [
        { feature: 'sample.website', label: 'Sample feature A', credits: 2_310 },
        { feature: 'sample.unknown', label: null, credits: null },
      ],
      byDay: [
        { date: '2026-12-02', credits: 1_200 },
        { date: '2026-12-31x', credits: 400 },
        { date: '2026-12-05', credits: 1_110 },
      ],
    }),
  },
  unnamed: {
    label: 'Unnamed feature',
    state: success({
      ...sampleUsage(3_000, 'ok'),
      byFeature: [
        { feature: 'sample.website', label: 'Sample feature A', credits: 2_100 },
        { feature: 'content.new_task_key', label: '', credits: 900 },
      ],
    }),
  },
  loading: { label: 'Loading', state: { status: 'loading' } },
  error: {
    label: 'Error',
    state: {
      status: 'error',
      error: new ApiRequestError({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service unavailable.',
        requestId: null,
      }),
    },
  },
} satisfies Record<string, { label: string; state: DataState<AiUsage> }>;

type ScenarioKey = keyof typeof SCENARIOS;

function success(data: AiUsage): DataState<AiUsage> {
  return { status: 'success', data };
}

export function AiUsageDemo() {
  const [scenario, setScenario] = useState<ScenarioKey>('warning');
  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label="Card state" className="flex flex-wrap gap-2">
        {(Object.keys(SCENARIOS) as ScenarioKey[]).map((key) => (
          <Button
            key={key}
            size="sm"
            variant={key === scenario ? 'primary' : 'secondary'}
            aria-pressed={key === scenario}
            onClick={() => {
              setScenario(key);
            }}
          >
            {SCENARIOS[key].label}
          </Button>
        ))}
      </div>
      <AiUsageCard
        state={SCENARIOS[scenario].state}
        onRetry={() => undefined}
        locale={LOCALE}
        timezone={TIMEZONE}
      />
    </div>
  );
}
