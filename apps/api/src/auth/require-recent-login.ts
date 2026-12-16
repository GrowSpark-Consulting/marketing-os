/**
 * requireRecentLogin (Week 1 plan day 3; CLAUDE.md rule 12): Owner-only sensitive actions need a
 * sign-in (or re-verification) within the last 10 minutes. Otherwise 403 FORBIDDEN with
 * `details: { reason: "reauth_required", maxAgeMinutes }`: the web app asks the user to verify again
 * (Clerk reverification) and retries.
 *
 * The time comes from the sign-in adapter (`lastSignInAt`; for Clerk, the `fva` claim).
 */
import { findContext, ForbiddenError } from '@marketing-os/core';
import type { Request, RequestHandler } from 'express';
import { authOf } from './auth-state.js';

export const RECENT_LOGIN_MINUTES = 10;

/** Throws the reauth_required error unless the user signed in within `maxAgeMinutes`. */
export function assertRecentLogin(
  req: Request,
  maxAgeMinutes = RECENT_LOGIN_MINUTES,
  now: number = Date.now(),
): void {
  const { lastSignInAt } = authOf(req);
  const fresh =
    lastSignInAt !== null &&
    now - lastSignInAt.getTime() <= maxAgeMinutes * 60_000 &&
    // A time in the future means a bad clock or a bad token: not "recent".
    lastSignInAt.getTime() <= now + 60_000;
  if (!fresh) {
    throw new ForbiddenError('Please sign in again to continue.', {
      details: { reason: 'reauth_required', maxAgeMinutes },
    });
  }
  // Lets packages/vault see that this request passed the check (connected accounts, D13).
  findContext()?.markRecentLogin();
}

export function requireRecentLogin(maxAgeMinutes = RECENT_LOGIN_MINUTES): RequestHandler {
  return (req, _res, next) => {
    assertRecentLogin(req, maxAgeMinutes);
    next();
  };
}
