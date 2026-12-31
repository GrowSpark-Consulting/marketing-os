/**
 * BullMQ workers (Week 1 plan day 5): one Worker per queue that has job definitions. Each job is
 * dispatched by name to its definition and run through runJob (define-job.ts), so every job gets the
 * same payload check, business check, context, logging and Sentry reporting.
 */
import type { Logger } from '@marketing-os/core';
import { DelayedError, UnrecoverableError, Worker } from 'bullmq';
import {
  JobPostponedError,
  MAX_CRASHES,
  runJob,
  type JobDefinition,
  type JobRuntime,
} from './define-job.js';
import type { QueueName } from './job-type.js';
import { workerConnection } from './queues.js';

export interface WorkersOptions {
  redisUrl: string;
  prefix?: string;
  // Definitions of different payload types live in one list.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each definition checks its own payload with Zod
  definitions: readonly JobDefinition<any>[];
  runtime: JobRuntime;
  /** Jobs run at once per queue. Default 5. */
  concurrency?: Partial<Record<QueueName, number>>;
  /** Tests only: notice a dead worker sooner than after 30 seconds. */
  stalledCheck?: { lockDuration: number; stalledInterval: number };
}

export interface Workers {
  readonly queues: readonly QueueName[];
  /** Waits for running jobs. `force` (tests: a worker that dies) leaves them where they are. */
  close(force?: boolean): Promise<void>;
}

/** Throws if two definitions share a job name. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see WorkersOptions.definitions
export function definitionsByName(definitions: readonly JobDefinition<any>[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see WorkersOptions.definitions
  const byName = new Map<string, JobDefinition<any>>();
  for (const definition of definitions) {
    if (byName.has(definition.type.name)) {
      throw new Error(`Two job definitions are named ${definition.type.name}.`);
    }
    byName.set(definition.type.name, definition);
  }
  return byName;
}

export function startWorkers(options: WorkersOptions): Workers {
  const byName = definitionsByName(options.definitions);
  const queueNames = [...new Set(options.definitions.map((d) => d.type.queue))];
  const logger: Logger = options.runtime.logger;

  const workers = queueNames.map((queue) => {
    const worker = new Worker(
      queue,
      async (job, token) => {
        const definition = byName.get(job.name);
        if (definition === undefined || definition.type.queue !== queue) {
          logger.error({ jobId: job.id, jobName: job.name, queue }, 'unknown job name');
          throw new UnrecoverableError('unknown_job');
        }
        try {
          return await runJob(
            definition,
            {
              id: job.id ?? '',
              name: job.name,
              data: job.data,
              attemptsMade: job.attemptsMade,
              maxAttempts: job.opts.attempts ?? 1,
              starts: job.attemptsStarted,
              crashes: job.stalledCounter,
            },
            options.runtime,
          );
        } catch (error) {
          if (!(error instanceof JobPostponedError)) throw error;
          // Back into the queue for later; BullMQ counts no attempt for a DelayedError.
          await job.moveToDelayed(Date.now() + error.delayMs, token);
          throw new DelayedError();
        }
      },
      {
        connection: workerConnection(options.redisUrl),
        concurrency: options.concurrency?.[queue] ?? 5,
        // runJob gives up a job that keeps crashing the worker, and says so (MAX_CRASHES). BullMQ's own limit would
        // fail it without a word, and after the second time already.
        maxStalledCount: MAX_CRASHES + 5,
        ...options.stalledCheck,
        ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
      },
    );
    // Without an 'error' listener a worker can stop processing (BullMQ docs). Log once per outage.
    let outage = false;
    worker.on('error', (error) => {
      if (!outage) logger.warn({ err: error, queue }, 'worker connection error');
      outage = true;
    });
    worker.on('stalled', (jobId) => {
      logger.warn({ jobId, queue }, 'a worker died while it ran this job; it runs again');
    });
    worker.on('ready', () => {
      if (outage) logger.info({ queue }, 'worker connection restored');
      outage = false;
    });
    return worker;
  });

  return {
    queues: queueNames,
    async close(force = false) {
      // Waits for running jobs to finish (no new ones start).
      await Promise.allSettled(workers.map((worker) => worker.close(force)));
    },
  };
}
