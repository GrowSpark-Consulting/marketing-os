import type { JobStatus } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { ApiRequestError } from './errors';
import { isPollDone, JOB_POLLING, nextPollDelay, pollJob, type JobPollState } from './jobs';

const job = (state: JobStatus['state']): JobStatus => ({
  id: 'job-1',
  name: 'ai.test',
  state,
  attempts: state === 'queued' ? 0 : 1,
  createdAt: '2026-12-17T05:00:00.000Z',
  finishedAt: state === 'completed' || state === 'failed' ? '2026-12-17T05:00:04.000Z' : null,
  failureCode: state === 'failed' ? 'SERVICE_UNAVAILABLE' : null,
  result: state === 'completed' ? { text: 'Hello' } : null,
});

const apiError = (status: number, code: ApiRequestError['code']) =>
  new ApiRequestError({ status, code, message: code, requestId: null });

/** Runs pollJob on a fake clock: each wait moves the clock on instead of sleeping. */
async function run(answers: (JobStatus | Error)[]) {
  let clock = 0;
  const waits: number[] = [];
  const updates: JobPollState[] = [];
  let calls = 0;
  await pollJob({
    fetchJob: () => {
      const answer = answers[Math.min(calls, answers.length - 1)];
      calls += 1;
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer as JobStatus);
    },
    onUpdate: (state) => updates.push(state),
    signal: new AbortController().signal,
    now: () => clock,
    wait: (ms) => {
      waits.push(ms);
      clock += ms;
      return Promise.resolve();
    },
  });
  return { waits, updates, calls, last: updates.at(-1) };
}

describe('nextPollDelay', () => {
  it('polls every second for 10 seconds, then every 4 seconds, and stops at 2 minutes', () => {
    expect(nextPollDelay(0)).toBe(1000);
    expect(nextPollDelay(9_999)).toBe(1000);
    expect(nextPollDelay(10_000)).toBe(JOB_POLLING.slowIntervalMs);
    expect(nextPollDelay(118_000)).toBe(2000);
    expect(nextPollDelay(120_000)).toBeNull();
  });
});

describe('pollJob', () => {
  it('reports each state until the job completes', async () => {
    const { updates, waits, last } = await run([job('queued'), job('running'), job('completed')]);
    expect(updates.map((u) => u.status)).toEqual(['polling', 'polling', 'completed']);
    expect(waits).toEqual([1000, 1000]);
    expect(last).toMatchObject({ status: 'completed', job: { result: { text: 'Hello' } } });
  });

  it('stops at a failed job', async () => {
    const { last } = await run([job('failed')]);
    expect(last).toMatchObject({ status: 'failed', job: { failureCode: 'SERVICE_UNAVAILABLE' } });
  });

  it('retries a 503 and a dropped connection with the next poll', async () => {
    const { last, calls } = await run([
      apiError(503, 'SERVICE_UNAVAILABLE'),
      apiError(0, 'NETWORK_ERROR'),
      job('completed'),
    ]);
    expect(calls).toBe(3);
    expect(last?.status).toBe('completed');
  });

  it('reports a 404 as gone and other errors as final', async () => {
    expect((await run([apiError(404, 'NOT_FOUND')])).last).toEqual({ status: 'gone' });
    expect((await run([apiError(401, 'UNAUTHENTICATED')])).last?.status).toBe('error');
  });

  it('gives up after 2 minutes with the last job it saw', async () => {
    const { last, waits } = await run([job('running')]);
    expect(waits.reduce((a, b) => a + b, 0)).toBe(120_000);
    expect(last).toMatchObject({ status: 'timed_out', job: { state: 'running' } });
    expect(isPollDone(last ?? { status: 'idle' })).toBe(true);
  });

  it('stops quietly when aborted', async () => {
    const controller = new AbortController();
    const updates: JobPollState[] = [];
    await pollJob({
      fetchJob: () => {
        controller.abort();
        return Promise.resolve(job('running'));
      },
      onUpdate: (state) => updates.push(state),
      signal: controller.signal,
    });
    expect(updates).toEqual([]);
  });
});
