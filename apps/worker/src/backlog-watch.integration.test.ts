/** The five-minute look at the backlog (Week 10), with real queues in Redis; no worker takes the jobs. */
import { randomUUID } from 'node:crypto';
import { createLogger, type ErrorReporter } from '@marketing-os/core';
import { createQueues, QUEUE_NAMES } from '@marketing-os/queue';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createBacklogWatch, OUTBOX_LATE_MS, QUEUE_LATE_MS } from './backlog-watch.js';

const redisUrl = process.env.REDIS_URL ?? '';
const queues = createQueues({ redisUrl, prefix: `test-watch-${randomUUID().slice(0, 8)}` });
const logger = createLogger({ level: 'silent' });
const HOUR = 3_600_000;

afterEach(async () => {
  for (const name of QUEUE_NAMES) await queues.get(name).obliterate({ force: true });
});
afterAll(() => queues.close());

function setUp(from: Pick<typeof queues, 'get'> = queues, readTimeoutMs?: number) {
  const start = Date.now();
  const state = { at: start, oldest: undefined as number | undefined, reports: [] as string[] };
  const errorReporter: ErrorReporter = {
    enabled: true,
    captureException: (_error, { tags }) =>
      void state.reports.push(`${tags?.['alert'] ?? ''} ${tags?.['where'] ?? ''}`),
    close: () => Promise.resolve(),
  };
  const watch = createBacklogWatch({
    outbox: {
      listPending: () =>
        Promise.resolve(
          state.oldest === undefined ? [] : [{ createdAt: new Date(state.oldest) } as never],
        ),
    },
    queues: from,
    logger,
    errorReporter,
    now: () => new Date(state.at),
    ...(readTimeoutMs === undefined ? {} : { readTimeoutMs }),
  });
  return { state, watch, start };
}

describe('the look at the backlog', () => {
  it('is quiet while work gets through', async () => {
    const { state, watch, start } = setUp();
    state.oldest = start - 1000;
    await queues.get('default').add('x', {});
    // Planned for next week: that is not waiting.
    await queues.get('default').add('later', {}, { delay: 7 * 24 * HOUR });
    await watch.runOnce();
    expect(state.reports).toEqual([]);
  });

  it('reports a full outbox once, again after an hour, and anew after it was empty', async () => {
    const { state, watch, start } = setUp();
    state.oldest = start - OUTBOX_LATE_MS - 1000;
    await watch.runOnce();
    await watch.runOnce();
    expect(state.reports).toEqual(['outbox_behind outbox']);
    state.at = start + HOUR;
    await watch.runOnce();
    expect(state.reports).toHaveLength(2);
    state.oldest = undefined;
    await watch.runOnce();
    state.oldest = start;
    await watch.runOnce();
    expect(state.reports).toHaveLength(3);
  });

  it('reports the queue whose jobs do not start, also background jobs, but not one paused on purpose', async () => {
    const { state, watch, start } = setUp();
    await queues.get('ai').add('x', {}, { priority: 10 });
    state.at = start + QUEUE_LATE_MS + 5000;
    await watch.runOnce();
    expect(state.reports).toEqual(['queue_behind ai']);
    const other = setUp();
    await queues.get('ai').pause();
    other.state.at = other.start + QUEUE_LATE_MS + 5000;
    await other.watch.runOnce();
    expect(other.state.reports).toEqual([]);
    await queues.get('ai').resume();
  });

  it('Redis away: said after the second look, not for a blip', async () => {
    const gone = createQueues({ redisUrl: 'redis://127.0.0.1:1' });
    const { state, watch } = setUp(gone, 500);
    try {
      await watch.runOnce();
      expect(state.reports).toEqual([]);
      await watch.runOnce();
      expect(state.reports).toEqual(QUEUE_NAMES.map((name) => `backlog_not_readable ${name}`));
    } finally {
      await gone.close();
    }
  });
});
