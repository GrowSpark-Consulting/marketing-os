/**
 * BullMQ queues and job options (Week 1 plan day 5).
 *
 * - Every job: 5 attempts with exponential backoff (2 s, 4 s, 8 s, 16 s). Failed jobs are kept 30
 *   days for inspection; completed jobs are cleaned up after a day (the jobs endpoint can still show
 *   a finished test job). Redis uses `noeviction` (BullMQ requires it; infra/docker-compose.yml).
 * - Job IDs: the job type's deterministic ID, or a new UUID v7. Never BullMQ's counter (rule 5).
 * - Producer connections fail fast while Redis is down (no offline queue), so the API answers 503
 *   and the outbox relay keeps its rows for the next try instead of hanging.
 */
import { randomUUIDv7 } from 'node:crypto';
import { ServiceUnavailableError } from '@marketing-os/core';
import { Queue, type JobsOptions } from 'bullmq';
import type { z } from 'zod';
import {
  isValidJobId,
  QUEUE_NAMES,
  type JobPayloadSchema,
  type JobType,
  type QueueName,
} from './job-type.js';

export const DEFAULT_JOB_OPTIONS = Object.freeze({
  attempts: 5,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: { age: 24 * 60 * 60, count: 10_000 },
  removeOnFail: { age: 30 * 24 * 60 * 60 },
} satisfies JobsOptions);

/** How long queueing a job may take before it counts as "Redis unavailable". */
export const ADD_TIMEOUT_MS = 3000;

/**
 * Rejects when `promise` takes longer than `ms`. BullMQ waits for the connection before running a
 * command, so without this a call made while Redis is down would hang instead of failing.
 */
export async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${what} timed out`);
      error.name = 'QueueTimeoutError';
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export interface QueueConnectionOptions {
  redisUrl: string;
  /** Redis key prefix; tests use their own so runs never share queues. Default BullMQ's `bull`. */
  prefix?: string;
  /** Tests only: shorter backoff. Production always uses DEFAULT_JOB_OPTIONS. */
  jobOptions?: Partial<JobsOptions>;
}

/** Connection settings for producers (Queue): fail fast while Redis is unreachable. */
export function producerConnection(redisUrl: string) {
  return {
    url: redisUrl,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    retryStrategy: (attempt: number) => Math.min(attempt * 200, 2000),
  };
}

/** Connection settings for workers: BullMQ requires maxRetriesPerRequest null there. */
export function workerConnection(redisUrl: string) {
  return {
    url: redisUrl,
    maxRetriesPerRequest: null,
    retryStrategy: (attempt: number) => Math.min(attempt * 500, 5000),
  };
}

export interface Queues {
  get(name: QueueName): Queue;
  close(): Promise<void>;
}

export function createQueues(options: QueueConnectionOptions): Queues {
  const queues = new Map<QueueName, Queue>();
  for (const name of QUEUE_NAMES) {
    const queue = new Queue(name, {
      connection: producerConnection(options.redisUrl),
      defaultJobOptions: { ...DEFAULT_JOB_OPTIONS, ...options.jobOptions },
      ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    });
    // Without a listener an 'error' event would crash the process; outages surface on add().
    queue.on('error', () => undefined);
    queues.set(name, queue);
  }
  return {
    get(name) {
      const queue = queues.get(name);
      if (queue === undefined) throw new Error(`Unknown queue "${name}".`);
      return queue;
    },
    async close() {
      await Promise.allSettled([...queues.values()].map((queue) => queue.close()));
    },
  };
}

/** The job ID for a payload: deterministic when the type defines one, else a new UUID v7. */
export function jobIdFor<S extends JobPayloadSchema>(
  type: JobType<S>,
  payload: z.output<S>,
): string {
  const id = type.jobId === undefined ? randomUUIDv7() : type.jobId(payload);
  if (!isValidJobId(id)) throw new Error(`Job ${type.name}: invalid job ID.`);
  return id;
}

/**
 * Queues a job now (no data change to commit with it, e.g. the AI test). Validates the payload with
 * the job's schema. Redis down → 503 SERVICE_UNAVAILABLE. For jobs that follow a data change, write
 * an outbox row in the same transaction instead (outbox.ts).
 */
export async function addJob<S extends JobPayloadSchema>(
  queues: Queues,
  type: JobType<S>,
  input: z.input<S>,
): Promise<{ jobId: string }> {
  const payload = type.schema.parse(input);
  const jobId = jobIdFor(type, payload);
  try {
    await withTimeout(
      queues.get(type.queue).add(type.name, payload, {
        jobId,
        ...(type.priority === undefined || type.priority === 0 ? {} : { priority: type.priority }),
        ...(type.attempts === undefined ? {} : { attempts: type.attempts }),
      }),
      ADD_TIMEOUT_MS,
      'queueing a job',
    );
  } catch (error) {
    throw new ServiceUnavailableError(undefined, { cause: error });
  }
  return { jobId };
}

/** The states the API shows (contracts JOB_STATES). */
export type JobSnapshotState = 'queued' | 'running' | 'retrying' | 'completed' | 'failed';

/** A job as the API may see it. `businessId` comes from the payload: callers must compare it. */
export interface JobSnapshot {
  id: string;
  name: string;
  queue: QueueName;
  businessId: string | undefined;
  state: JobSnapshotState;
  /** Runs made so far. */
  attempts: number;
  createdAt: Date;
  finishedAt: Date | undefined;
  /** For a failed job: the error code BullMQ stored (define-job.ts stores codes only). */
  failureCode: string | undefined;
  returnValue: unknown;
}

function snapshotState(state: string, attemptsMade: number): JobSnapshotState | undefined {
  switch (state) {
    case 'waiting':
    case 'prioritized':
    case 'waiting-children':
      return 'queued';
    case 'delayed':
      return attemptsMade > 0 ? 'retrying' : 'queued';
    case 'active':
      return 'running';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    default:
      return undefined;
  }
}

/**
 * Looks a job up by ID in every queue. Undefined when the ID is not a valid job ID or the job does not
 * exist (any more: completed jobs are removed after a day). Redis down → 503.
 *
 * The state is read before the job: `completed` and `failed` are final, and BullMQ writes them in
 * the same script as the attempt count, finish time and result, so a job read after its final state
 * is consistent. Read the other way round, a job finishing between the two reads showed a final
 * state with the previous attempt count (the flaky ai.test test, day 9).
 */
export async function findJob(queues: Queues, jobId: string): Promise<JobSnapshot | undefined> {
  if (!isValidJobId(jobId)) return undefined;
  try {
    for (const queueName of QUEUE_NAMES) {
      const queue = queues.get(queueName);
      const rawState = await withTimeout(queue.getJobState(jobId), ADD_TIMEOUT_MS, 'reading a job');
      if (rawState === 'unknown') continue;
      const job = await withTimeout(queue.getJob(jobId), ADD_TIMEOUT_MS, 'reading a job');
      // Removed between the two reads.
      if (job === undefined) continue;
      const state = snapshotState(rawState, job.attemptsMade);
      if (state === undefined) return undefined;
      const data: unknown = job.data;
      const businessId =
        typeof data === 'object' &&
        data !== null &&
        'businessId' in data &&
        typeof data.businessId === 'string'
          ? data.businessId.toLowerCase()
          : undefined;
      return {
        id: jobId,
        name: job.name,
        queue: queueName,
        businessId,
        state,
        attempts: job.attemptsMade,
        createdAt: new Date(job.timestamp),
        finishedAt: job.finishedOn === undefined ? undefined : new Date(job.finishedOn),
        failureCode: state === 'failed' && job.failedReason !== '' ? job.failedReason : undefined,
        returnValue: state === 'completed' ? (job.returnvalue as unknown) : undefined,
      };
    }
    return undefined;
  } catch (error) {
    throw new ServiceUnavailableError(undefined, { cause: error });
  }
}
