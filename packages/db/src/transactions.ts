/**
 * Serializable transactions on the tenant client, for checks that must hold under concurrency, such
 * as "a business always keeps at least one Owner" (two Owners demoting each other at the same time
 * must not both succeed) and "an invitation is used once".
 *
 * PostgreSQL aborts one of two conflicting serializable transactions (Prisma P2034). The whole
 * transaction is retried a few times; if it still conflicts, the P2034 error is thrown and the API
 * reports 409 CONFLICT (concurrent_change).
 */
import { isTransactionConflict } from './errors.js';
import type { TenantClient } from './tenant.js';

type TransactionCallback = Parameters<TenantClient['$transaction']>[0];
/** The client inside a tenant transaction: same tenant scoping, no nested $transaction. */
export type TenantTransaction = Parameters<
  Extract<TransactionCallback, (...args: never[]) => unknown>
>[0];

export async function runSerializable<T>(
  db: TenantClient,
  fn: (tx: TenantTransaction) => Promise<T>,
  attempts = 3,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await db.$transaction(fn, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (!isTransactionConflict(error) || attempt >= attempts) throw error;
    }
  }
}
