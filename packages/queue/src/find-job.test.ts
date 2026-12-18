/**
 * findJob reads the job's state before the job itself (day 9 fix of the flaky ai.test test).
 * The fake queue finishes the job the moment it is read, replaying the race: read in the old
 * order, the snapshot was `completed` with the previous attempt count.
 */
import type { Queue } from 'bullmq';
import { describe, expect, it } from 'vitest';
import { findJob, type Queues } from './queues.js';

const JOB_ID = 'ai-test-0193';

function racingQueues() {
  const reads: string[] = [];
  const job = {
    state: 'active' as string,
    attemptsMade: 1,
    finishedOn: undefined as number | undefined,
  };
  const finish = () => {
    job.state = 'completed';
    job.attemptsMade = 2;
    job.finishedOn = Date.now();
  };
  const ai = {
    getJobState: (id: string) => {
      reads.push('state');
      return Promise.resolve(id === JOB_ID ? job.state : 'unknown');
    },
    getJob: (id: string) => {
      reads.push('job');
      if (id !== JOB_ID) return Promise.resolve(undefined);
      const snapshot = {
        id,
        name: 'ai.test',
        data: { businessId: 'B1' },
        attemptsMade: job.attemptsMade,
        timestamp: 1,
        finishedOn: job.finishedOn,
        failedReason: '',
        returnvalue: { text: 'hi' },
        getState: () => Promise.resolve(job.state),
      };
      finish(); // The job completes right after this read.
      return Promise.resolve(snapshot);
    },
  };
  const empty = {
    getJobState: () => {
      reads.push('state');
      return Promise.resolve('unknown');
    },
    getJob: () => {
      reads.push('job');
      return Promise.resolve(undefined);
    },
  };
  const queues: Queues = {
    get: (name) => (name === 'ai' ? ai : empty) as unknown as Queue,
    close: () => Promise.resolve(),
  };
  return { queues, reads };
}

describe('findJob', () => {
  it('reads the state first, so a job finishing meanwhile is never final with an old attempt count', async () => {
    const { queues, reads } = racingQueues();
    const snapshot = await findJob(queues, JOB_ID);
    // default queue: state only (unknown, so its job is never read); ai queue: state, then job.
    expect(reads).toEqual(['state', 'state', 'job']);
    expect(snapshot).toMatchObject({ queue: 'ai', state: 'running', attempts: 1 });

    // The next read sees the finished job, consistent with its final state.
    expect(await findJob(queues, JOB_ID)).toMatchObject({
      state: 'completed',
      attempts: 2,
      returnValue: { text: 'hi' },
    });
  });

  it('is undefined for an unknown job', async () => {
    const { queues } = racingQueues();
    expect(await findJob(queues, 'nothing-here')).toBeUndefined();
  });
});
