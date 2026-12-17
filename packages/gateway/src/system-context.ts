/**
 * Runs follow-up work (activity entries, notifications) as the system, in the business of the
 * current request or job: same request and correlation IDs, actor `system`, no user. Used for events
 * that the platform causes rather than a person (AI allowance levels, AI paused, approval expiry).
 */
import { getContext, runWithContext, type TenantDatabase } from '@marketing-os/core';

export function asSystem<T>(database: TenantDatabase, fn: () => Promise<T>): Promise<T> {
  const ctx = getContext();
  return runWithContext(
    {
      requestId: ctx.requestId,
      correlationId: ctx.correlationId,
      actorType: 'system',
      database,
      businessId: ctx.requireBusinessId(),
    },
    fn,
  );
}

/** Runs `fn` as the system in `businessId` (scripts and jobs outside a request). */
export function asSystemIn<T>(
  database: TenantDatabase,
  businessId: string,
  requestId: string,
  fn: () => Promise<T>,
): Promise<T> {
  return runWithContext({ requestId, actorType: 'system', database, businessId }, fn);
}
