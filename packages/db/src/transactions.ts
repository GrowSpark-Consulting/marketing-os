/**
 * Serializable transactions on the tenant client, for checks that must hold under concurrency, such
 * as "a business always keeps at least one Owner" (two Owners demoting each other at the same time
 * must not both succeed) and "an invitation is used once".
 *
 * PostgreSQL aborts one of two conflicting serializable transactions (Prisma P2034). The whole
 * transaction is retried; if it still conflicts after the last attempt, the P2034 error is thrown
 * and the API reports 409 CONFLICT (concurrent_change).
 *
 * Conflicts also happen between businesses that share nothing (false positives): PostgreSQL locks
 * the index *pages* a serializable transaction read, and UUID v7 keys made at the same moment land
 * on the same page. So a burst of unrelated transactions (many sign-ups or onboarding answers at
 * once) aborts each other. Retrying at once only repeats the collision, so each retry first waits a
 * random time that grows with the attempt ("full jitter" backoff), which spreads the retries out.
 * Day 10: 3 immediate attempts made 16 simultaneous invitation accepts in 16 businesses fail
 * (apps/api serializable-contention.integration.test.ts).
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { isTransactionConflict } from './errors.js';
import { JIT_OFF, type TenantClient } from './tenant.js';

type TransactionCallback = Parameters<TenantClient['$transaction']>[0];
/** The client inside a tenant transaction: same tenant scoping, no nested $transaction. */
export type TenantTransaction = Parameters<
  Extract<TransactionCallback, (...args: never[]) => unknown>
>[0];

/**
 * Attempts in all (the first one and the retries). Of transactions that all conflict, at least one commits per round:
 * ten enquiries of one new person at the same moment can need ten. With 8 (until week 5) one of them was lost now and
 * then on a busy machine.
 */
export const SERIALIZABLE_ATTEMPTS = 12;
/** Longest wait before the first retry; doubled for each later retry, up to the cap. */
export const SERIALIZABLE_RETRY_BASE_MS = 15;
export const SERIALIZABLE_RETRY_CAP_MS = 1000;

/**
 * How long an attempt waits for a free connection (Prisma's default is 2 s). Week 5: a burst of enquiries of one
 * person holds connections while each waits its turn; the later ones should wait too, not fail.
 */
export const SERIALIZABLE_MAX_WAIT_MS = 10_000;

export interface SerializableRetryOptions {
  /** Waits before a retry (tests replace it). */
  wait?: (ms: number) => Promise<unknown>;
  /** A number in [0, 1) (tests replace it). */
  random?: () => number;
  /**
   * Longest run of one attempt, in ms (Prisma's default is 5 s). Day 12: an import batch of 500 rows
   * may need longer.
   */
  timeoutMs?: number;
}

/** Longest run of one `readWithoutJit`: a count right after a very large import can be slow (D35). */
export const READ_TIMEOUT_MS = 60_000;

/**
 * Runs one read with PostgreSQL's JIT compiler off (D35: it adds 200 to 300 ms to a segment query that itself takes
 * 100). Only for this read: `SET LOCAL` ends with the transaction. That is also what makes it safe behind Supabase's
 * transaction pooler, which keeps one server connection for a whole transaction and none between two.
 */
export function readWithoutJit<T>(
  db: TenantClient,
  read: (tx: TenantTransaction) => Promise<T>,
): Promise<T> {
  return db.$transaction(
    async (tx) => {
      // The tenant client's type hides raw SQL; it lets exactly this statement through (tenant.ts).
      await (tx as unknown as { $executeRaw(sql: typeof JIT_OFF): Promise<number> }).$executeRaw(
        JIT_OFF,
      );
      return read(tx);
    },
    { maxWait: SERIALIZABLE_MAX_WAIT_MS, timeout: READ_TIMEOUT_MS },
  );
}

/** How long to wait before retry number `retry` (1 for the first retry): full jitter. */
export function serializableRetryDelayMs(
  retry: number,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(
    SERIALIZABLE_RETRY_CAP_MS,
    SERIALIZABLE_RETRY_BASE_MS * 2 ** (retry - 1),
  );
  return Math.floor(random() * ceiling);
}

export async function runSerializable<T>(
  db: TenantClient,
  fn: (tx: TenantTransaction) => Promise<T>,
  attempts = SERIALIZABLE_ATTEMPTS,
  options: SerializableRetryOptions = {},
): Promise<T> {
  const wait = options.wait ?? sleep;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await db.$transaction(fn, {
        isolationLevel: 'Serializable',
        maxWait: SERIALIZABLE_MAX_WAIT_MS,
        ...(options.timeoutMs === undefined ? {} : { timeout: options.timeoutMs }),
      });
    } catch (error) {
      if (!isTransactionConflict(error) || attempt >= attempts) throw error;
      await wait(serializableRetryDelayMs(attempt, options.random));
    }
  }
}
