'use client';

import { useState } from 'react';
import { HeavyTaskNotice, type HeavyTaskAllowance, type HeavyTaskEstimate } from '@/components/ai';
import { Button } from '@/components/ui/button';
import { ApiRequestError } from '@/lib/api/errors';
import type { DataState } from '@/lib/api/hooks';

// SAMPLE DATA for design review only: made-up estimates, not API responses. Continue and Cancel
// only record the choice below; nothing runs, nothing is charged and nothing is saved.

const ALLOWANCE: HeavyTaskAllowance = { allowanceCredits: 10_000, level: 'ok' };

type Scenario = {
  label: string;
  estimate: DataState<HeavyTaskEstimate>;
  allowance: HeavyTaskAllowance | null;
};

const SCENARIOS = {
  normal: {
    label: 'Normal estimate',
    estimate: { status: 'success', data: { estimatedCredits: 1_200, percentOfAllowance: 12 } },
    allowance: ALLOWANCE,
  },
  nearLimit: {
    label: 'Near the limit',
    estimate: { status: 'success', data: { estimatedCredits: 1_650, percentOfAllowance: 16.5 } },
    allowance: { allowanceCredits: 10_000, level: 'warning' },
  },
  over: {
    label: 'Above 100%',
    estimate: { status: 'success', data: { estimatedCredits: 13_420, percentOfAllowance: 134.2 } },
    allowance: ALLOWANCE,
  },
  reached: {
    label: 'Allowance used up',
    estimate: { status: 'success', data: { estimatedCredits: 900, percentOfAllowance: 9 } },
    allowance: { allowanceCredits: 10_000, level: 'reached' },
  },
  invalid: {
    label: 'Invalid estimate',
    estimate: {
      status: 'success',
      data: { estimatedCredits: Number.NaN, percentOfAllowance: null },
    },
    allowance: ALLOWANCE,
  },
  noAllowance: {
    label: 'Missing allowance',
    estimate: { status: 'success', data: { estimatedCredits: 1_200, percentOfAllowance: null } },
    allowance: null,
  },
  zeroAllowance: {
    label: 'Zero allowance',
    estimate: { status: 'success', data: { estimatedCredits: 1_200, percentOfAllowance: null } },
    allowance: { allowanceCredits: 0, level: null },
  },
  loading: { label: 'Loading', estimate: { status: 'loading' }, allowance: ALLOWANCE },
  error: {
    label: 'Load error',
    estimate: {
      status: 'error',
      error: new ApiRequestError({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service unavailable.',
        requestId: null,
      }),
    },
    allowance: ALLOWANCE,
  },
} satisfies Record<string, Scenario>;

type ScenarioKey = keyof typeof SCENARIOS;

export function HeavyTaskDemo() {
  const [open, setOpen] = useState<ScenarioKey | null>(null);
  const [last, setLast] = useState('No choice yet.');
  const scenario: Scenario = SCENARIOS[open ?? 'normal'];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {(Object.keys(SCENARIOS) as ScenarioKey[]).map((key) => (
          <Button
            key={key}
            size="sm"
            onClick={() => {
              setOpen(key);
            }}
          >
            {SCENARIOS[key].label}
          </Button>
        ))}
      </div>
      <p className="text-body text-fg-subtle" aria-live="polite">
        Last choice (sample only, nothing runs or is saved): {last}
      </p>
      <HeavyTaskNotice
        open={open !== null}
        taskLabel="Sample heavy task"
        taskDescription="Sample description of what the task produces."
        estimate={scenario.estimate}
        onRetryEstimate={() => undefined}
        allowance={scenario.allowance}
        locale="en-IN"
        onContinue={({ dontRemind }) => {
          setLast(`Continue, don’t remind me: ${dontRemind ? 'yes' : 'no'}.`);
          setOpen(null);
        }}
        onCancel={() => {
          setLast('Cancel.');
          setOpen(null);
        }}
      />
    </div>
  );
}
