/**
 * What became of the events of the current business (D43), for `pnpm events:failed`: counts per event type and consumer, the
 * deliveries that were given up or got stuck, and putting those back in line. Reads one business: the context's.
 */
import { getContext } from '@marketing-os/core';
import { queueDelivery } from './events.js';

export interface EventCounts {
  eventType: string;
  consumer: string;
  delivered: number;
  /** Tries after the first one. */
  retried: number;
  dead: number;
  parked: number;
  /** Not finished yet. */
  waiting: number;
}

export async function eventCounts(since: Date): Promise<EventCounts[]> {
  const rows = await getContext().db.eventDelivery.groupBy({
    by: ['eventType', 'consumer', 'status'],
    where: { createdAt: { gte: since } },
    _count: { _all: true },
    _sum: { retries: true },
    orderBy: [{ eventType: 'asc' }, { consumer: 'asc' }],
  });
  const counts = new Map<string, EventCounts>();
  for (const { eventType, consumer, status, _count, _sum } of rows) {
    const key = `${eventType} ${consumer}`;
    const entry = counts.get(key) ?? {
      eventType,
      consumer,
      delivered: 0,
      retried: 0,
      dead: 0,
      parked: 0,
      waiting: 0,
    };
    const n = _count._all;
    if (status === 'done') entry.delivered += n;
    else if (status === 'dead') entry.dead += n;
    else if (status === 'parked') entry.parked += n;
    else entry.waiting += n;
    entry.retried += _sum.retries ?? 0;
    counts.set(key, entry);
  }
  return [...counts.values()];
}

export interface FailedDelivery {
  id: string;
  eventId: string;
  eventType: string;
  consumer: string;
  /** `stuck`: its job is gone, e.g. after a long outage. */
  state: 'dead' | 'parked' | 'stuck';
  attempts: number;
  lastError: string | null;
  createdAt: Date;
}

/** A try that is overdue for this long will not come by itself (its job has given up, about 17 minutes). */
const STUCK_MS = 60 * 60 * 1000;

const unfinished = (now: Date) => {
  const before = new Date(now.getTime() - STUCK_MS);
  return {
    OR: [
      { status: { in: ['dead' as const, 'parked' as const] } },
      { status: 'processing' as const, updatedAt: { lt: before } },
      { status: 'pending' as const, nextAttemptAt: null, updatedAt: { lt: before } },
      { status: 'pending' as const, nextAttemptAt: { lt: before } },
    ],
  };
};

/** Oldest first. */
export async function failedDeliveries(
  limit: number,
  now: Date = new Date(),
): Promise<FailedDelivery[]> {
  const rows = await getContext().db.eventDelivery.findMany({
    where: unfinished(now),
    orderBy: { id: 'asc' },
    take: limit,
  });
  return rows.map(
    ({ id, eventId, eventType, consumer, status, attempts, lastError, createdAt }) => ({
      id,
      eventId,
      eventType,
      consumer,
      state: status === 'dead' || status === 'parked' ? status : 'stuck',
      attempts,
      lastError,
      createdAt,
    }),
  );
}

/** Puts them back in line, with all their tries again. Returns how many. */
export async function retryFailedDeliveries(
  limit: number,
  now: Date = new Date(),
): Promise<number> {
  const { db } = getContext();
  let queued = 0;
  for (const { id } of await failedDeliveries(limit, now)) {
    queued += await db.$transaction(async (tx) => {
      // Still so: another retry may have been quicker.
      const { count } = await tx.eventDelivery.updateMany({
        where: { id, ...unfinished(now) },
        data: { status: 'pending', attempts: 0, nextAttemptAt: now, retries: { increment: 1 } },
      });
      if (count > 0) await queueDelivery(tx, id, 1);
      return count;
    });
  }
  return queued;
}
