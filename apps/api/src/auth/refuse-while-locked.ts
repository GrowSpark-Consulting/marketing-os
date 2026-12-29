/**
 * A business whose deletion is scheduled is locked (D36): every route of it answers 403 for every member, unless the
 * route registry says `whileLocked`. Runs after requireBusiness, so somebody else still gets 404.
 */
import { BUSINESS_LOCKED_REASON } from '@marketing-os/contracts';
import { ForbiddenError, getContext } from '@marketing-os/core';
import type { RequestHandler } from 'express';

const lockedUntil = new WeakMap<object, Date>();

/** requireBusiness read the business: remembered for this request. */
export function rememberLock(dueAt: Date | null): void {
  if (dueAt !== null) lockedUntil.set(getContext(), dueAt);
}

export const refuseWhileLocked: RequestHandler = (_req, _res, next) => {
  const dueAt = lockedUntil.get(getContext());
  if (dueAt !== undefined) {
    throw new ForbiddenError('This business is being deleted. An Owner can still cancel it.', {
      details: { reason: BUSINESS_LOCKED_REASON, dueAt: dueAt.toISOString() },
    });
  }
  next();
};
