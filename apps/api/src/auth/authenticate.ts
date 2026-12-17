/**
 * authenticate (Week 1 plan day 3; D1): verifies `Authorization: Bearer <session token>` with the
 * sign-in adapter, then creates or updates our users row and puts the user in the request context.
 *
 * 401 UNAUTHENTICATED: no or malformed header, invalid or expired token.
 * 503 SERVICE_UNAVAILABLE: sign-in is not configured (no Clerk keys locally) or the provider is down.
 */
import {
  getContext,
  ServiceUnavailableError,
  UnauthenticatedError,
  type SignInAdapter,
} from '@marketing-os/core';
import type { IdentityStore } from '@marketing-os/db';
import type { RequestHandler } from 'express';
import { setAuth } from './auth-state.js';
import { userRateLimit, type GeneralRateLimits, type RateLimitStore } from './rate-limit.js';

const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]+)$/;
/** Session tokens are JWTs of a few kilobytes at most. */
const MAX_TOKEN_LENGTH = 8192;

export interface AuthenticateDependencies {
  signIn: SignInAdapter | undefined;
  identity: Pick<IdentityStore, 'syncUser'>;
}

export function authenticate(deps: AuthenticateDependencies): RequestHandler {
  return async (req, _res, next) => {
    if (deps.signIn === undefined) {
      throw new ServiceUnavailableError('Sign-in is not configured on this server.');
    }
    const header = req.headers.authorization ?? '';
    const token = BEARER.exec(header)?.[1];
    if (token === undefined || token.length > MAX_TOKEN_LENGTH) {
      throw new UnauthenticatedError();
    }
    const session = await deps.signIn.verifySession(token);
    const user = await deps.identity.syncUser({
      provider: session.provider,
      providerUserId: session.providerUserId,
      email: session.email,
      name: session.name,
    });
    getContext().setUser(user.id);
    setAuth(req, {
      userId: user.id,
      email: user.email,
      name: user.name,
      lastSignInAt: session.lastSignInAt,
    });
    next();
  };
}

/**
 * Sign-in followed by the general per-user rate limit (day 7). Every router that needs a signed-in
 * user uses this, so no signed-in route is left without a per-user limit.
 */
export function signedIn(
  deps: AuthenticateDependencies & {
    rateLimits: RateLimitStore;
    generalRateLimits: GeneralRateLimits;
  },
): RequestHandler[] {
  return [authenticate(deps), userRateLimit(deps.rateLimits, deps.generalRateLimits)];
}
