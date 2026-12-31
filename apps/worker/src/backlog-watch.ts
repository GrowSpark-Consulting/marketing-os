/**
 * Is work getting through? (Week 10; docs/ops/monitoring.md.) Every five minutes the worker looks at what waits longest: in
 * the outbox (database → Redis) and in each queue (Redis → worker). Too long, or not readable twice in a row, is reported
 * to Sentry once, and again every hour while it lasts. The counts are logged each time: that is our queue depth.
 *
 * It says nothing when the worker itself is dead: Render's own notification does.
 */
import type { ErrorReporter, Logger } from '@marketing-os/core';
import type { OutboxRelayStore } from '@marketing-os/db/outbox-relay';
import { QUEUE_NAMES, withTimeout, type Queues } from '@marketing-os/queue';

export const WATCH_INTERVAL_MS = 5 * 60_000;
/** An event normally leaves the outbox within two seconds. */
export const OUTBOX_LATE_MS = 5 * 60_000;
/** A job normally starts within a second; a large import may hold up the others for a few minutes. */
export const QUEUE_LATE_MS = 10 * 60_000;
const REPEAT_MS = 60 * 60_000;
const READ_TIMEOUT_MS = 10_000;

export type BacklogAlert = 'outbox_behind' | 'queue_behind' | 'backlog_not_readable';

export interface BacklogWatchOptions {
  outbox: Pick<OutboxRelayStore, 'listPending'>;
  queues: Pick<Queues, 'get'>;
  logger: Logger;
  errorReporter: ErrorReporter;
  now?: () => Date;
  intervalMs?: number;
  readTimeoutMs?: number;
}

export interface BacklogWatch {
  start(): void;
  /** One look (also used by tests). Never throws. */
  runOnce(): Promise<void>;
  stop(): Promise<void>;
}

export function createBacklogWatch(options: BacklogWatchOptions): BacklogWatch {
  const { outbox, queues, logger, errorReporter } = options;
  const now = options.now ?? (() => new Date());
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  const reportedAt = new Map<string, number>();
  const unreadable = new Map<string, number>();

  function judge(bad: boolean, alert: BacklogAlert, where: string, waitedMs?: number): void {
    const key = `${alert}:${where}`;
    if (!bad) {
      if (reportedAt.delete(key)) logger.info({ alert, where }, 'backlog is over');
      return;
    }
    const at = now().getTime();
    const last = reportedAt.get(key);
    if (last !== undefined && at - last < REPEAT_MS) return;
    reportedAt.set(key, at);
    logger.error({ alert, where, waitedMs }, 'work is not getting through');
    errorReporter.captureException(new Error(`${alert}: ${where}`), { tags: { alert, where } });
  }

  async function look(where: string, read: () => Promise<void>): Promise<void> {
    try {
      await withTimeout(read(), options.readTimeoutMs ?? READ_TIMEOUT_MS, 'reading the backlog');
      unreadable.delete(where);
      judge(false, 'backlog_not_readable', where);
    } catch (error) {
      const times = (unreadable.get(where) ?? 0) + 1;
      unreadable.set(where, times);
      logger.warn({ err: error, where, times }, 'backlog not readable');
      judge(times >= 2, 'backlog_not_readable', where);
    }
  }

  async function pass(): Promise<void> {
    const age = (since: number) => now().getTime() - since;
    const outboxLook = look('outbox', async () => {
      const [oldest] = await outbox.listPending(1);
      const waitedMs = oldest === undefined ? 0 : age(oldest.createdAt.getTime());
      judge(waitedMs > OUTBOX_LATE_MS, 'outbox_behind', 'outbox', waitedMs);
    });
    const queueLooks = QUEUE_NAMES.map((name) =>
      look(name, async () => {
        const queue = queues.get(name);
        const [counts, paused, waiting] = await Promise.all([
          queue.getJobCounts('waiting', 'prioritized', 'active', 'delayed', 'failed'),
          queue.isPaused(),
          // The one that is next in line has waited longest.
          queue.getJobs(['waiting', 'prioritized'], 0, 0, true),
        ]);
        logger.info({ queue: name, paused, ...counts }, 'queue depth');
        const oldest = Math.max(0, ...waiting.map((job) => age(job.timestamp + job.delay)));
        // Paused on purpose (OpenAI refused our account): that has its own alert, `ai_account`.
        judge(!paused && oldest > QUEUE_LATE_MS, 'queue_behind', name, oldest);
      }),
    );
    await Promise.all([outboxLook, ...queueLooks]);
  }

  const runOnce = () =>
    (running ??= pass().finally(() => {
      running = undefined;
    }));

  return {
    start() {
      if (timer !== undefined) return;
      timer = setInterval(() => void runOnce(), options.intervalMs ?? WATCH_INTERVAL_MS);
      timer.unref();
    },
    runOnce,
    async stop() {
      clearInterval(timer);
      timer = undefined;
      await running;
    },
  };
}
