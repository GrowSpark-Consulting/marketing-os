/**
 * The outbox relay (Week 1 plan day 5), run by the worker: every second it reads unsent outbox rows
 * of every business (the one general cross-business read, @marketing-os/db/outbox-relay; the narrow guarded exceptions are listed in CLAUDE.md rule 8), queues
 * each as a BullMQ job and marks it sent.
 *
 * - Redis down: queueing fails, the row stays unsent (attempts + 1, last_error = short code) and the
 *   batch stops; the next tick tries again. Nothing is lost.
 * - Crash between queueing and marking sent: the next tick queues the row again with the same job ID,
 *   which BullMQ ignores while the job exists, so the job still runs once.
 * - Several worker instances: each may pick the same row; the job ID dedupes it the same way.
 */
import type { Logger } from '@marketing-os/core';
import type { OutboxRelayStore, PendingOutboxEvent } from '@marketing-os/db/outbox-relay';
import { jobAttempts, jobPriority, QUEUE_NAMES, type QueueName } from './job-type.js';
import { ADD_TIMEOUT_MS, withTimeout, type Queues } from './queues.js';

export interface RelayOptions {
  store: OutboxRelayStore;
  /** Queues one row as a job. Default with `queues`: queue.add(jobName, payload, { jobId }). */
  enqueue: (event: PendingOutboxEvent) => Promise<void>;
  logger: Logger;
  /** Default 1000 ms (plan: every 1–2 s). */
  intervalMs?: number;
  /** Rows per tick. Default 100. */
  batchSize?: number;
  now?: () => Date;
}

export interface RelayTickResult {
  sent: number;
  failed: number;
}

export interface OutboxRelay {
  /** One pass; exported for tests. Never throws. */
  tick(): Promise<RelayTickResult>;
  start(): void;
  /** Stops the timer and waits for a running tick. */
  stop(): Promise<void>;
}

function isQueueName(name: string): name is QueueName {
  return (QUEUE_NAMES as readonly string[]).includes(name);
}

/**
 * The standard enqueue: the row's queue, job name, payload and job ID; a row with `runAt` in the
 * future becomes a delayed job (BullMQ `delay`, in milliseconds from now).
 */
export function enqueueToQueues(
  queues: Queues,
  now: () => Date = () => new Date(),
): RelayOptions['enqueue'] {
  return async (event) => {
    if (!isQueueName(event.queue)) throw new RelayError('unknown_queue');
    const delay = event.runAt === null ? 0 : Math.max(0, event.runAt.getTime() - now().getTime());
    const priority = jobPriority(event.jobName);
    const attempts = jobAttempts(event.jobName);
    await withTimeout(
      queues.get(event.queue).add(event.jobName, event.payload, {
        jobId: event.jobId,
        ...(delay > 0 ? { delay } : {}),
        ...(priority > 0 ? { priority } : {}),
        ...(attempts === undefined ? {} : { attempts }),
      }),
      ADD_TIMEOUT_MS,
      'queueing an outbox event',
    );
  };
}

class RelayError extends Error {
  constructor(code: string) {
    super(code);
    this.name = 'RelayError';
  }
}

function failureReason(error: unknown): string {
  if (error instanceof RelayError) return error.message;
  const code = (error as { code?: unknown }).code;
  const name = error instanceof Error ? error.name : 'Error';
  return typeof code === 'string' && /^[A-Z_]{2,40}$/.test(code) ? `${name}:${code}` : name;
}

export function createOutboxRelay(options: RelayOptions): OutboxRelay {
  const intervalMs = options.intervalMs ?? 1000;
  const batchSize = options.batchSize ?? 100;
  const now = options.now ?? (() => new Date());
  const logger = options.logger.child({ component: 'outbox-relay' });
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<RelayTickResult> | undefined;
  let stopped = false;
  // Log an outage once, not every second.
  let outage = false;

  async function runTick(): Promise<RelayTickResult> {
    const result: RelayTickResult = { sent: 0, failed: 0 };
    let rows: PendingOutboxEvent[];
    try {
      rows = await options.store.listPending(batchSize);
    } catch (error) {
      if (!outage) logger.warn({ err: error }, 'outbox relay cannot read the outbox');
      outage = true;
      return result;
    }
    for (const row of rows) {
      const ids = { outboxEventId: row.id, businessId: row.businessId, jobId: row.jobId };
      try {
        await options.enqueue(row);
      } catch (error) {
        result.failed += 1;
        const reason = failureReason(error);
        if (!outage)
          logger.warn({ ...ids, reason }, 'outbox relay could not queue a job; will retry');
        outage = true;
        await options.store.recordFailure(row.id, reason).catch(() => undefined);
        // Redis is probably down: stop this batch and try again on the next tick.
        break;
      }
      try {
        if (await options.store.markSent(row.id, now())) result.sent += 1;
        logger.debug({ ...ids, jobName: row.jobName }, 'outbox event queued');
      } catch (error) {
        // Queued but not marked: the next tick queues it again and the job ID dedupes it.
        logger.warn({ ...ids, err: error }, 'outbox relay could not mark an event sent');
        break;
      }
    }
    if (outage && result.failed === 0) {
      logger.info('outbox relay recovered');
      outage = false;
    }
    return result;
  }

  const relay: OutboxRelay = {
    async tick() {
      if (running !== undefined) return running;
      running = runTick().finally(() => {
        running = undefined;
      });
      return running;
    },
    start() {
      if (timer !== undefined) return;
      stopped = false;
      const loop = () => {
        void relay.tick().finally(() => {
          if (!stopped) timer = setTimeout(loop, intervalMs);
        });
      };
      timer = setTimeout(loop, 0);
    },
    async stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      await running;
    },
  };
  return relay;
}
