/**
 * Platform maintenance in the worker (Week 2 plan day 11; D15): every hour, delete the idempotency
 * records (stored responses, D15) past their 24 hours, for every business and for the user routes.
 * Stored responses can hold contact details, so they must not outlive their window.
 *
 * This is a platform job with no business: it cannot go through scheduleTask (every scheduled_tasks
 * row belongs to a business, CLAUDE.md rule 2), so it runs as a timer like the outbox relay. Several
 * workers may run it at once: deleting expired rows twice is harmless. It logs counts only.
 */
import type { Logger } from '@marketing-os/core';
import type { MaintenanceStore } from '@marketing-os/db/maintenance';
import type { TaskRecoveryCounts } from './task-recovery.js';

export const MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000;

export interface MaintenanceOptions {
  store: Pick<MaintenanceStore, 'deleteExpiredIdempotencyKeys'>;
  logger: Logger;
  /** Queues the deletions of businesses that stand still again (D36); how many. */
  resumeDeletions?: (now: Date) => Promise<number>;
  /** Queues scheduled tasks again whose job Redis lost (D49). */
  recoverTasks?: () => Promise<TaskRecoveryCounts>;
  now?: () => Date;
  intervalMs?: number;
}

export interface Maintenance {
  /** Runs once now, then every interval. */
  start(): void;
  /** One pass (also used by tests). Never throws: a failure is logged and the next pass retries. */
  runOnce(): Promise<void>;
  /** Stops the timer and waits for a running pass. */
  stop(): Promise<void>;
}

export function createMaintenance(options: MaintenanceOptions): Maintenance {
  const now = options.now ?? (() => new Date());
  const intervalMs = options.intervalMs ?? MAINTENANCE_INTERVAL_MS;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;

  async function pass(): Promise<void> {
    try {
      const counts = await options.store.deleteExpiredIdempotencyKeys(now());
      options.logger.info(counts, 'expired idempotency records deleted');
    } catch (error) {
      options.logger.warn({ err: error }, 'idempotency clean-up failed; retried next hour');
    }
    try {
      const resumed = (await options.resumeDeletions?.(now())) ?? 0;
      if (resumed > 0) options.logger.warn({ resumed }, 'business deletions resumed');
    } catch (error) {
      options.logger.warn({ err: error }, 'business deletions not checked; retried next hour');
    }
    try {
      const counts = await options.recoverTasks?.();
      if (counts !== undefined && counts.requeued + counts.failed > 0) {
        options.logger.warn(counts, 'scheduled tasks without a job');
      }
    } catch (error) {
      options.logger.warn({ err: error }, 'scheduled tasks not compared; retried next hour');
    }
  }

  function runOnce(): Promise<void> {
    // Never two passes at once in one worker.
    running ??= pass().finally(() => {
      running = undefined;
    });
    return running;
  }

  return {
    start() {
      if (timer !== undefined) return;
      void runOnce();
      timer = setInterval(() => void runOnce(), intervalMs);
      timer.unref();
    },
    runOnce,
    async stop() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      await running;
    },
  };
}
