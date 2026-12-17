import type { JobStatus } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { failureMessage, viewOf } from './ai-test-card';

const job = (state: JobStatus['state'], failureCode: string | null = null): JobStatus => ({
  id: 'job-1',
  name: 'ai.test',
  state,
  attempts: 1,
  createdAt: '2026-12-17T05:00:00.000Z',
  finishedAt: null,
  failureCode,
  result: null,
});

describe('AI test card states', () => {
  it('shows the job state in words while it runs, with no percentage', () => {
    expect(viewOf({ status: 'polling', job: null })).toEqual({
      phase: 'working',
      statusLabel: 'Starting',
    });
    expect(viewOf({ status: 'polling', job: job('retrying') }).statusLabel).toBe('Trying again');
  });

  it('explains a failed, gone or slow job', () => {
    expect(viewOf({ status: 'failed', job: job('failed', 'AI_ALLOWANCE_REACHED') })).toEqual({
      phase: 'failed',
      errorMessage: failureMessage('AI_ALLOWANCE_REACHED'),
    });
    expect(viewOf({ status: 'gone' }).errorMessage).toContain('24 hours');
    expect(viewOf({ status: 'timed_out', job: null }).errorMessage).toContain(
      'longer than expected',
    );
    expect(failureMessage('SOMETHING_NEW')).toBe('The AI test did not finish. Try again later.');
  });
});
