'use client';

/**
 * Following a background job (GET …/jobs/{jobId}, contracts shared/ai.ts; Week 1 plan day 5).
 *
 * Polling rule from Dev A (17 Dec 2026): every second for the first 10 seconds, then every 3–5
 * seconds (4 here), and stop after 2 minutes. A 503 or a dropped connection is retried with the next
 * poll: reading a job never creates one. `completed` and `failed` are final. A job finished more than
 * 24 hours ago, or one of another business, is 404.
 *
 * The API reports only the state: no progress percentage and no cancel, so none is shown.
 */
import type { JobState, JobStatus } from '@marketing-os/contracts';
import { useEffect, useRef, useState } from 'react';
import { ApiRequestError } from './errors';
import { useApi } from './hooks';

export const JOB_POLLING = {
  fastIntervalMs: 1_000,
  fastPhaseMs: 10_000,
  slowIntervalMs: 4_000,
  giveUpAfterMs: 120_000,
} as const;

const FINAL_STATES: readonly JobState[] = ['completed', 'failed'];

export function isFinalJobState(state: JobState): boolean {
  return FINAL_STATES.includes(state);
}

/** Milliseconds until the next poll, `elapsedMs` after polling started; null when it is time to stop. */
export function nextPollDelay(elapsedMs: number, rule = JOB_POLLING): number | null {
  if (elapsedMs >= rule.giveUpAfterMs) return null;
  const delay = elapsedMs < rule.fastPhaseMs ? rule.fastIntervalMs : rule.slowIntervalMs;
  // The last poll happens at the 2-minute mark, not after it.
  return Math.min(delay, rule.giveUpAfterMs - elapsedMs);
}

/** Errors worth another poll: the API or the network was briefly unavailable, or a short 429. */
function isRetryable(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    (error.code === 'SERVICE_UNAVAILABLE' ||
      error.code === 'NETWORK_ERROR' ||
      error.code === 'RATE_LIMITED')
  );
}

export type JobPollState =
  | { status: 'idle' }
  /** Not final yet. `job` is null until the first answer arrives. */
  | { status: 'polling'; job: JobStatus | null }
  | { status: 'completed'; job: JobStatus }
  | { status: 'failed'; job: JobStatus }
  /** 404: the job is gone (finished more than 24 hours ago) or not in this business. */
  | { status: 'gone' }
  /** Still not final after 2 minutes. The job may still finish; polling stopped. */
  | { status: 'timed_out'; job: JobStatus | null }
  /** An error that another poll would not fix (signed out, wrong response, …). */
  | { status: 'error'; error: unknown; job: JobStatus | null };

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Polls one job until it is final, gone, failing for good or 2 minutes old, reporting each state.
 * Stops quietly when `signal` aborts. Not tied to React, so the schedule is testable on its own.
 */
export async function pollJob(options: {
  fetchJob: (signal: AbortSignal) => Promise<JobStatus>;
  onUpdate: (state: JobPollState) => void;
  signal: AbortSignal;
  now?: () => number;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  rule?: typeof JOB_POLLING;
}): Promise<void> {
  const { fetchJob, onUpdate, signal } = options;
  const now = options.now ?? Date.now;
  const wait = options.wait ?? sleep;
  const started = now();
  let job: JobStatus | null = null;

  // A function, so the check is read again after each await.
  const stopped = () => signal.aborted;
  const finish = (state: JobPollState) => {
    onUpdate(state);
  };

  for (;;) {
    if (stopped()) return;
    try {
      job = await fetchJob(signal);
      if (stopped()) return;
      if (job.state === 'completed' || job.state === 'failed') {
        finish({ status: job.state, job });
        return;
      }
      onUpdate({ status: 'polling', job });
    } catch (error) {
      if (stopped()) return;
      if (error instanceof ApiRequestError && error.code === 'NOT_FOUND') {
        finish({ status: 'gone' });
        return;
      }
      if (!isRetryable(error)) {
        finish({ status: 'error', error, job });
        return;
      }
      // Retryable: keep showing what we have and try again at the next poll.
    }
    const delay = nextPollDelay(now() - started, options.rule);
    if (delay === null) {
      finish({ status: 'timed_out', job });
      return;
    }
    await wait(delay, signal);
  }
}

/** True once polling has stopped for good (anything but idle and polling). */
export function isPollDone(state: JobPollState): boolean {
  return state.status !== 'idle' && state.status !== 'polling';
}

/**
 * The state of job `jobId` in `businessId`, polled while the component is mounted. A null jobId is
 * idle. A new jobId starts a new poll; unmounting stops it. `onDone` runs once when polling stops
 * (for example to reload the AI usage after an AI job).
 */
export function useJobStatus(
  businessId: string,
  jobId: string | null,
  onDone?: (state: JobPollState) => void,
): JobPollState {
  const api = useApi();
  // The latest API client and callback, without restarting the poll (and its 2-minute clock).
  const apiRef = useRef(api);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    apiRef.current = api;
    onDoneRef.current = onDone;
  });
  const [result, setResult] = useState<{ jobId: string; state: JobPollState }>();

  useEffect(() => {
    if (jobId === null) return;
    const controller = new AbortController();
    void pollJob({
      fetchJob: (signal) => apiRef.current.getJob(businessId, jobId, signal),
      onUpdate: (state) => {
        setResult({ jobId, state });
        if (isPollDone(state)) onDoneRef.current?.(state);
      },
      signal: controller.signal,
    });
    return () => {
      controller.abort();
    };
  }, [businessId, jobId]);

  if (jobId === null) return { status: 'idle' };
  if (result?.jobId !== jobId) return { status: 'polling', job: null };
  return result.state;
}

/**
 * Polls `fetchJob` until polling stops and resolves with the last state (completed, failed, gone,
 * timed out or error). For one-off waits inside an action (Write with AI); screens that show the
 * job while it runs use useJobStatus.
 */
export function waitForJob(
  fetchJob: (signal: AbortSignal) => Promise<JobStatus>,
  signal: AbortSignal = new AbortController().signal,
  rule: typeof JOB_POLLING = JOB_POLLING,
): Promise<JobPollState> {
  return new Promise((resolve) => {
    let last: JobPollState = { status: 'idle' };
    void pollJob({
      fetchJob,
      rule,
      signal,
      onUpdate: (state) => {
        last = state;
        if (isPollDone(state)) resolve(state);
      },
    }).then(() => {
      // Aborted before a final state: report what was seen last.
      if (!isPollDone(last)) resolve(last);
    });
  });
}
