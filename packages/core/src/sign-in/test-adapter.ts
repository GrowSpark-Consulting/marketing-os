/**
 * Test implementation of the sign-in adapter: signed test tokens, so tests and CI never call Clerk
 * (Week 1 plan day 3). A token is a compact HS256 JWT signed with a random per-adapter secret, so a
 * token from one test run (or a forged one) is refused like a bad provider token.
 *
 * Never used by the API server: server.ts only builds the Clerk adapter. It refuses to run with
 * NODE_ENV=production as a second fence.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { UnauthenticatedError } from '../errors.js';
import type { SignInAdapter, VerifiedSession } from './adapter.js';

export const TEST_PROVIDER = 'test';

export interface TestTokenClaims {
  /** Provider user ID. */
  sub: string;
  email: string;
  name?: string | null;
  /** Default: now. `null` means "unknown" (requireRecentLogin then refuses). */
  lastSignInAt?: Date | null;
  /** Lifetime in seconds. Default 300; a negative value issues an expired token. */
  expiresInSeconds?: number;
}

export interface TestSignIn {
  adapter: SignInAdapter;
  issueToken: (claims: TestTokenClaims) => string;
}

interface Payload {
  sub: string;
  email: string;
  name: string | null;
  lsa: number | null;
  iat: number;
  exp: number;
}

const base64url = (value: Buffer | string) => Buffer.from(value).toString('base64url');
const HEADER = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

export function createTestSignIn(options: { now?: () => number } = {}): TestSignIn {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('The test sign-in adapter must not be used in production.');
  }
  const now = options.now ?? Date.now;
  const secret = randomBytes(32);
  const sign = (input: string) => createHmac('sha256', secret).update(input).digest();

  const invalid = () => new UnauthenticatedError('The session is invalid or has expired.');

  return {
    issueToken(claims) {
      const iat = Math.floor(now() / 1000);
      const lastSignIn = claims.lastSignInAt === undefined ? new Date(now()) : claims.lastSignInAt;
      const payload: Payload = {
        sub: claims.sub,
        email: claims.email,
        name: claims.name ?? null,
        lsa: lastSignIn === null ? null : lastSignIn.getTime(),
        iat,
        exp: iat + (claims.expiresInSeconds ?? 300),
      };
      const body = `${HEADER}.${base64url(JSON.stringify(payload))}`;
      return `${body}.${base64url(sign(body))}`;
    },

    adapter: {
      provider: TEST_PROVIDER,
      verifySession(token): Promise<VerifiedSession> {
        const parts = token.split('.');
        if (parts.length !== 3 || parts[0] !== HEADER) return Promise.reject(invalid());
        const [header, body, signature] = parts as [string, string, string];
        const expected = sign(`${header}.${body}`);
        const given = Buffer.from(signature, 'base64url');
        if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
          return Promise.reject(invalid());
        }
        let payload: Payload;
        try {
          payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Payload;
        } catch {
          return Promise.reject(invalid());
        }
        if (payload.exp * 1000 <= now()) return Promise.reject(invalid());
        return Promise.resolve({
          provider: TEST_PROVIDER,
          providerUserId: payload.sub,
          email: payload.email.trim().toLowerCase(),
          name: payload.name,
          lastSignInAt: payload.lsa === null ? null : new Date(payload.lsa),
        });
      },
    },
  };
}
