/**
 * Clerk implementation of the sign-in adapter (D1), with @clerk/backend 3.39 (checked against the
 * current Clerk docs on 16 Dec 2026: verifyToken, session token claims, reverification).
 *
 * 1. The session token is verified with `verifyToken`. With CLERK_JWT_KEY (the instance's PEM public
 *    key) this is networkless; without it, Clerk's JWKS is fetched with the secret key and cached.
 *    `authorizedParties` (our CORS origins) rejects tokens minted for another site.
 * 2. "Time of last sign-in" comes from the `fva` claim (factor verification age): minutes since the
 *    last first-factor and second-factor verification, -1 when never. Clerk's own reverification uses
 *    the same claim. We take the most recent factor and subtract it from `iat` (the token's issue
 *    time); `iat` itself is not the sign-in time, because Clerk refreshes tokens about every minute.
 * 3. Default session tokens carry no email or name. The verified primary email and full name come
 *    from Clerk's Backend API (users.getUser), cached per user for 5 minutes. Only a *verified*
 *    primary email is accepted, because invitations are matched on it.
 *
 * A token with session status `pending` (Clerk session tasks) is refused.
 */
import { createClerkClient, verifyToken } from '@clerk/backend';
import { isClerkAPIResponseError, TokenVerificationError } from '@clerk/backend/errors';
import { InternalError, ServiceUnavailableError, UnauthenticatedError } from '../errors.js';
import type { SignInAdapter, VerifiedSession } from './adapter.js';

export const CLERK_PROVIDER = 'clerk';

/** The claims we read from a verified Clerk session token. */
export interface ClerkSessionClaims {
  sub: string;
  iat: number;
  fva?: readonly number[] | undefined;
  sts?: string | undefined;
}

export interface ClerkUserProfile {
  /** The verified primary email, or null if the primary email is missing or not verified. */
  email: string | null;
  name: string | null;
}

export interface ClerkSignInOptions {
  secretKey: string;
  /** PEM public key for networkless verification (CLERK_JWT_KEY). Optional. */
  jwtKey?: string | undefined;
  /** Origins allowed to have minted the token (the `azp` claim): our web app origins. */
  authorizedParties: readonly string[];
  profileCacheTtlMs?: number;
  profileCacheMaxEntries?: number;
  now?: () => number;
  /** Test seams: replace the calls to Clerk. Production code passes neither. */
  verify?: (token: string) => Promise<ClerkSessionClaims>;
  fetchProfile?: (userId: string) => Promise<ClerkUserProfile>;
}

/** Reasons that mean "Clerk could not be reached", not "the token is bad". */
const UNAVAILABLE_REASONS = new Set(['jwk-remote-failed-to-load']);
/** Reasons that mean our configuration is wrong (a bug to fix, not the user's fault). */
const CONFIG_REASONS = new Set([
  'secret-key-invalid',
  'jwk-local-missing',
  'jwk-failed-to-resolve',
]);

const MINUTE_MS = 60_000;

/** The most recent factor verification from `fva`, or null. Exported for tests. */
export function lastVerifiedAt(claims: Pick<ClerkSessionClaims, 'iat' | 'fva'>): Date | null {
  if (!Array.isArray(claims.fva)) return null;
  const ages = claims.fva.filter(
    (age): age is number => typeof age === 'number' && Number.isFinite(age) && age >= 0,
  );
  if (ages.length === 0) return null;
  return new Date(claims.iat * 1000 - Math.min(...ages) * MINUTE_MS);
}

export function createClerkSignIn(options: ClerkSignInOptions): SignInAdapter {
  if (options.secretKey === '') throw new InternalError('Clerk secret key is not configured.');
  const now = options.now ?? Date.now;
  const ttl = options.profileCacheTtlMs ?? 5 * MINUTE_MS;
  const maxEntries = options.profileCacheMaxEntries ?? 10_000;
  const cache = new Map<string, { profile: ClerkUserProfile; expiresAt: number }>();

  const verify =
    options.verify ??
    (async (token: string): Promise<ClerkSessionClaims> => {
      const payload = await verifyToken(token, {
        secretKey: options.secretKey,
        jwtKey: options.jwtKey,
        authorizedParties: [...options.authorizedParties],
      });
      return { sub: payload.sub, iat: payload.iat, fva: payload.fva, sts: payload.sts };
    });

  let clerk: ReturnType<typeof createClerkClient> | undefined;
  const fetchProfile =
    options.fetchProfile ??
    (async (userId: string): Promise<ClerkUserProfile> => {
      clerk ??= createClerkClient({ secretKey: options.secretKey });
      const user = await clerk.users.getUser(userId);
      const primary = user.primaryEmailAddress;
      const name = user.fullName?.trim() ?? '';
      return {
        email:
          primary !== null && primary.verification?.status === 'verified'
            ? primary.emailAddress
            : null,
        name: name === '' ? null : name,
      };
    });

  async function profileFor(userId: string): Promise<ClerkUserProfile> {
    const cached = cache.get(userId);
    if (cached !== undefined && cached.expiresAt > now()) return cached.profile;
    let profile: ClerkUserProfile;
    try {
      profile = await fetchProfile(userId);
    } catch (error) {
      if (isClerkAPIResponseError(error) && error.status === 404) {
        throw new UnauthenticatedError('Sign-in is required.');
      }
      throw new ServiceUnavailableError(undefined, { cause: error });
    }
    cache.delete(userId);
    if (cache.size >= maxEntries) {
      const oldest = cache.keys().next();
      if (oldest.done !== true) cache.delete(oldest.value);
    }
    cache.set(userId, { profile, expiresAt: now() + ttl });
    return profile;
  }

  return {
    provider: CLERK_PROVIDER,
    async verifySession(token): Promise<VerifiedSession> {
      if (token === '') throw new UnauthenticatedError();
      let claims: ClerkSessionClaims;
      try {
        claims = await verify(token);
      } catch (error) {
        if (error instanceof TokenVerificationError) {
          if (UNAVAILABLE_REASONS.has(error.reason)) {
            throw new ServiceUnavailableError(undefined, { cause: error });
          }
          if (CONFIG_REASONS.has(error.reason)) {
            throw new InternalError('Sign-in is misconfigured.', { cause: error });
          }
        }
        // Never echo the provider's reason to the client.
        throw new UnauthenticatedError('The session is invalid or has expired.', { cause: error });
      }
      if (claims.sub === '' || claims.sts === 'pending') {
        throw new UnauthenticatedError('The session is invalid or has expired.');
      }

      const profile = await profileFor(claims.sub);
      if (profile.email === null) {
        throw new UnauthenticatedError('A verified email address is required.', {
          details: { reason: 'email_not_verified' },
        });
      }
      return {
        provider: CLERK_PROVIDER,
        providerUserId: claims.sub,
        email: profile.email.trim().toLowerCase(),
        name: profile.name,
        lastSignInAt: lastVerifiedAt(claims),
      };
    },
  };
}
