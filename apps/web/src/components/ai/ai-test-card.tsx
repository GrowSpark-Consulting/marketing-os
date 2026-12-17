'use client';

import type { JobState } from '@marketing-os/contracts';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { describeError } from '@/lib/api/errors';
import { useApi } from '@/lib/api/hooks';
import { useJobStatus, type JobPollState } from '@/lib/api/jobs';
import { toAiPausedStatus } from './adapters';
import { AiMessage } from './ai-message';
import { useAiUsage } from './ai-usage-context';
import { AiWorkingState, type AiWorkingPhase } from './ai-working-state';
import { useAiTask } from './use-ai-task';

/** The AI test task (ai_feature_tiers; Week 1 plan day 5). Light: 1 credit, no notice. */
export const AI_TEST_TASK = 'ai.test';

const STATE_LABEL: Record<JobState, string> = {
  queued: 'Waiting to start',
  running: 'Writing a short test reply',
  retrying: 'Trying again',
  completed: 'Done',
  failed: 'Did not finish',
};

/** A sentence for a failed job's `failureCode` (an error code, never a message). */
export function failureMessage(code: string | null): string {
  switch (code) {
    case 'AI_ALLOWANCE_REACHED':
      return 'The monthly AI allowance is used up, so the test did not run.';
    case 'SERVICE_UNAVAILABLE':
      return 'AI was not available, so the test did not finish. Try again later.';
    case 'RATE_LIMITED':
      return 'There were too many AI requests. Wait a few minutes and try again.';
    default:
      return 'The AI test did not finish. Try again later.';
  }
}

type View = { phase: AiWorkingPhase; statusLabel?: string; errorMessage?: string };

/** What the working indicator shows for each poll state. The API gives the state only, no percent. */
export function viewOf(state: JobPollState): View {
  switch (state.status) {
    case 'idle':
      return { phase: 'idle' };
    case 'polling':
      return {
        phase: 'working',
        statusLabel: state.job ? STATE_LABEL[state.job.state] : 'Starting',
      };
    case 'completed':
      return { phase: 'completed', statusLabel: 'Done' };
    case 'failed':
      return { phase: 'failed', errorMessage: failureMessage(state.job.failureCode) };
    case 'gone':
      return {
        phase: 'failed',
        errorMessage: 'This test is no longer available. Results are kept for 24 hours.',
      };
    case 'timed_out':
      return {
        phase: 'failed',
        errorMessage:
          'The test is taking longer than expected. It may still finish; run it again later to check.',
      };
    case 'error':
      return { phase: 'failed', errorMessage: describeError(state.error) };
  }
}

/**
 * "Test AI" for Owners and Admins (POST …/ai/test, then GET …/jobs/{jobId}): one short generation
 * that checks AI works for this business and uses 1 credit. It runs through the heavy-task flow
 * (estimate first), shows the job's state while it runs and the reply when it is done, then reloads
 * the AI usage.
 *
 * The API does not take an Idempotency-Key on this route yet (Day 6), so the button stays disabled
 * from the click until the job is final: a double click cannot queue two tests.
 */
export function AiTestCard({
  businessId,
  locale,
  className,
}: {
  businessId: string;
  locale: string;
  className?: string | undefined;
}) {
  const api = useApi();
  const usage = useAiUsage();
  // Owners and Admins: both may save "don't remind me" (drafts.write).
  const task = useAiTask(businessId, { locale, canRemember: true });
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJobStatus(businessId, jobId, () => {
    usage.reload();
  });

  const paused = toAiPausedStatus(usage.state) === 'paused';
  const busy = starting || job.status === 'polling';
  const view = viewOf(job);

  async function runTest() {
    if (busy) return;
    setStarting(true);
    setStartError(null);
    try {
      const started = await task.run({ task: AI_TEST_TASK, units: 1 }, (confirmed) =>
        api.startAiTest(businessId, confirmed ? { confirmed: true } : {}),
      );
      if (started) setJobId(started.jobId);
    } catch (error) {
      setStartError(describeError(error));
    } finally {
      setStarting(false);
    }
  }

  return (
    <Card className={className}>
      <CardHeader
        title="Test AI"
        description="Runs one short AI reply to check that AI works for this business. It uses 1 credit."
        actions={
          <Button
            variant="secondary"
            disabled={busy || paused}
            aria-busy={busy ? true : undefined}
            onClick={() => {
              void runTest();
            }}
          >
            {busy ? 'Testing…' : 'Run AI test'}
          </Button>
        }
      />

      {paused && (
        <p className="text-body text-fg-subtle">AI is paused, so the test cannot run right now.</p>
      )}

      {startError && (
        <AiMessage tone="danger" role="alert" title="The AI test could not start">
          {startError}
        </AiMessage>
      )}

      <AiWorkingState
        phase={view.phase}
        taskLabel="AI test"
        statusLabel={view.statusLabel}
        errorMessage={view.errorMessage}
        onRetry={
          view.phase === 'failed' && !paused
            ? () => {
                void runTest();
              }
            : undefined
        }
      />

      {job.status === 'completed' && job.job.result && (
        <blockquote className="mt-3 rounded-md border border-stroke bg-surface-subtle px-4 py-3 text-body text-fg">
          {job.job.result.text}
        </blockquote>
      )}

      {task.notice}
    </Card>
  );
}
