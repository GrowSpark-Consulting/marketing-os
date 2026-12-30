/**
 * What a module does the moment its business is locked for deletion, and when an Owner keeps it after all (D36, D38): for
 * things that must change at once and in both directions, such as the website renderer's list of host names, which has no
 * database to look in. Taking things down for good stays with the module's `BusinessEraser` (eraser.ts).
 *
 * Both run inside the transaction that locks or unlocks the business: write rows and queue jobs with
 * `enqueueInTransaction`, never call another service here. Throwing undoes the whole request. A job queued in `locked`
 * runs only if its type is `whileLocked`. How to add one: docs/api/business-deletion.md.
 */
import type { TenantTransaction } from '@marketing-os/db';
import type { LockedDomain } from '../domains/claims.js';

export interface BusinessLockHook {
  module: string;
  /** `domains`: what the business had until now; already released. */
  locked(tx: TenantTransaction, change: { domains: readonly LockedDomain[] }): Promise<void>;
  /** `domains`: what it has again, as before. `lost`: addresses that another business took in the meantime. */
  unlocked(
    tx: TenantTransaction,
    change: { domains: readonly LockedDomain[]; lost: readonly string[] },
  ): Promise<void>;
}

export function checkedLockHooks(hooks: readonly BusinessLockHook[]): readonly BusinessLockHook[] {
  if (new Set(hooks.map((hook) => hook.module)).size !== hooks.length) {
    throw new Error('Two lock hooks have the same module.');
  }
  return hooks;
}
