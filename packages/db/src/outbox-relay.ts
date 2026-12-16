/**
 * The outbox relay store (Week 1 plan day 5): the ONE documented place that reads business data
 * across businesses. The relay in the worker (packages/queue, relay.ts) uses it to find outbox rows
 * that are not queued yet, hand them to BullMQ and mark them sent.
 *
 * Published as the subpath `@marketing-os/db/outbox-relay`, which ESLint and the import guard allow
 * only in apps/worker and packages/queue. It is narrow on purpose:
 * - it reads only the outbox table, only unsent rows, only the columns the relay needs;
 * - it writes only `sent_at`, `attempts` and `last_error` of a row it was given by ID;
 * - each row keeps its own business ID, and the job it becomes runs inside that business's
 *   context (defineJob checks the business before running).
 *
 * Writing outbox rows is NOT here: code writes them through the tenant client in the same
 * transaction as its data change (packages/queue, outbox.ts).
 */
import { databaseClientOf, type Database } from './database.js';
import { normaliseBusinessId } from './tenant.js';

/** An outbox row ready to be queued. */
export interface PendingOutboxEvent {
  id: string;
  businessId: string;
  queue: string;
  jobName: string;
  jobId: string;
  payload: unknown;
  correlationId: string;
  attempts: number;
  /** Queue as a delayed job that runs no earlier than this; null runs it now. */
  runAt: Date | null;
  createdAt: Date;
}

export interface OutboxRelayStore {
  /** Unsent rows of every business, oldest first. */
  listPending(limit: number): Promise<PendingOutboxEvent[]>;
  /** Sets sent_at once; returns false if the row was already sent (another relay won). */
  markSent(id: string, at: Date): Promise<boolean>;
  /** Counts a failed attempt to queue the row. `reason` is a short code, never a value. */
  recordFailure(id: string, reason: string): Promise<void>;
}

const MAX_REASON = 200;

export function createOutboxRelayStore(database: Database): OutboxRelayStore {
  const prisma = databaseClientOf(database);
  return {
    async listPending(limit) {
      const rows = await prisma.outboxEvent.findMany({
        where: { sentAt: null },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit,
        select: {
          id: true,
          businessId: true,
          queue: true,
          jobName: true,
          jobId: true,
          payload: true,
          correlationId: true,
          attempts: true,
          runAt: true,
          createdAt: true,
        },
      });
      return rows.map((row) => ({ ...row, businessId: normaliseBusinessId(row.businessId) }));
    },

    async markSent(id, at) {
      const result = await prisma.outboxEvent.updateMany({
        where: { id, sentAt: null },
        data: { sentAt: at },
      });
      return result.count === 1;
    },

    async recordFailure(id, reason) {
      await prisma.outboxEvent.updateMany({
        where: { id, sentAt: null },
        data: { attempts: { increment: 1 }, lastError: reason.slice(0, MAX_REASON) },
      });
    },
  };
}
