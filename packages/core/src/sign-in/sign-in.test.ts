/**
 * Sign-in adapters (Week 1 plan day 3). These tests never call Clerk: the Clerk adapter is tested
 * through its seams (verify, fetchProfile), the test adapter end to end.
 */
import { TokenVerificationError } from '@clerk/backend/errors';
import { describe, expect, it, vi } from 'vitest';
import { InternalError, ServiceUnavailableError, UnauthenticatedError } from '../errors.js';
import {
  createClerkSignIn,
  createTestSignIn,
  lastVerifiedAt,
  type ClerkSessionClaims,
  type ClerkUserProfile,
} from './index.js';

const NOW = Date.UTC(2026, 11, 16, 6, 0, 0);
const iat = Math.floor(NOW / 1000);

function clerk(
  claims: Partial<ClerkSessionClaims> | Error,
  profile: ClerkUserProfile | Error = { email: 'Asha@Example.com', name: 'Asha' },
) {
  const verify = vi.fn((_token: string) =>
    claims instanceof Error
      ? Promise.reject(claims)
      : Promise.resolve({ sub: 'user_1', iat, fva: [3, -1], ...claims }),
  );
  const fetchProfile = vi.fn((_id: string) =>
    profile instanceof Error ? Promise.reject(profile) : Promise.resolve(profile),
  );
  let now = NOW;
  const adapter = createClerkSignIn({
    secretKey: 'sk_test_unused',
    authorizedParties: ['http://localhost:3000'],
    verify,
    fetchProfile,
    now: () => now,
  });
  return { adapter, verify, fetchProfile, advance: (ms: number) => (now += ms) };
}

describe('Clerk sign-in adapter', () => {
  it('returns the provider identity, verified email (lower-case), name and last sign-in', async () => {
    const { adapter } = clerk({});
    await expect(adapter.verifySession('tok')).resolves.toEqual({
      provider: 'clerk',
      providerUserId: 'user_1',
      email: 'asha@example.com',
      name: 'Asha',
      lastSignInAt: new Date(NOW - 3 * 60_000),
    });
  });

  it('caches the profile for 5 minutes, then reads it again', async () => {
    const { adapter, fetchProfile, advance } = clerk({});
    await adapter.verifySession('tok');
    await adapter.verifySession('tok');
    expect(fetchProfile).toHaveBeenCalledTimes(1);
    advance(5 * 60_000 + 1);
    await adapter.verifySession('tok');
    expect(fetchProfile).toHaveBeenCalledTimes(2);
  });

  it('refuses an empty token without calling Clerk', async () => {
    const { adapter, verify } = clerk({});
    await expect(adapter.verifySession('')).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(verify).not.toHaveBeenCalled();
  });

  it('turns an invalid or expired token into 401 without echoing the reason', async () => {
    const { adapter } = clerk(
      new TokenVerificationError({ reason: 'token-expired', message: 'JWT is expired at x' }),
    );
    const error = await adapter.verifySession('tok').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnauthenticatedError);
    expect((error as Error).message).not.toContain('expired at');
  });

  it('turns "Clerk unreachable" into 503 and a bad configuration into 500', async () => {
    await expect(
      clerk(
        new TokenVerificationError({ reason: 'jwk-remote-failed-to-load', message: 'x' }),
      ).adapter.verifySession('tok'),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(
      clerk(
        new TokenVerificationError({ reason: 'secret-key-invalid', message: 'x' }),
      ).adapter.verifySession('tok'),
    ).rejects.toBeInstanceOf(InternalError);
    await expect(
      clerk({}, new Error('network down')).adapter.verifySession('tok'),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it('refuses a pending session and a person without a verified email', async () => {
    await expect(clerk({ sts: 'pending' }).adapter.verifySession('tok')).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
    const error = await clerk({}, { email: null, name: 'X' })
      .adapter.verifySession('tok')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnauthenticatedError);
    expect((error as UnauthenticatedError).details).toEqual({ reason: 'email_not_verified' });
  });

  it('refuses to start without a secret key', () => {
    expect(() => createClerkSignIn({ secretKey: '', authorizedParties: [] })).toThrow(
      InternalError,
    );
  });
});

describe('lastVerifiedAt (fva claim)', () => {
  it('uses the most recent factor and ignores -1 ("never")', () => {
    expect(lastVerifiedAt({ iat, fva: [30, 2] })).toEqual(new Date(NOW - 2 * 60_000));
    expect(lastVerifiedAt({ iat, fva: [7, -1] })).toEqual(new Date(NOW - 7 * 60_000));
    expect(lastVerifiedAt({ iat, fva: [-1, -1] })).toBeNull();
    expect(lastVerifiedAt({ iat })).toBeNull();
  });
});

describe('test sign-in adapter', () => {
  it('verifies the tokens it issued', async () => {
    const { adapter, issueToken } = createTestSignIn({ now: () => NOW });
    const lastSignInAt = new Date(NOW - 60_000);
    const token = issueToken({ sub: 'u-1', email: 'B@Example.com', name: 'B', lastSignInAt });
    await expect(adapter.verifySession(token)).resolves.toEqual({
      provider: 'test',
      providerUserId: 'u-1',
      email: 'b@example.com',
      name: 'B',
      lastSignInAt,
    });
  });

  it('refuses expired, tampered, foreign and malformed tokens', async () => {
    const one = createTestSignIn({ now: () => NOW });
    const other = createTestSignIn({ now: () => NOW });
    const expired = one.issueToken({ sub: 'u', email: 'a@x.io', expiresInSeconds: -1 });
    const good = one.issueToken({ sub: 'u', email: 'a@x.io' });
    const [h, b, s] = good.split('.') as [string, string, string];
    const forged = `${h}.${Buffer.from(JSON.stringify({ sub: 'admin', email: 'a@x.io', iat, exp: iat + 60 })).toString('base64url')}.${s}`;
    for (const token of [
      expired,
      forged,
      other.issueToken({ sub: 'u', email: 'a@x.io' }),
      'abc',
      '',
      `${h}.${b}`,
    ]) {
      await expect(one.adapter.verifySession(token)).rejects.toBeInstanceOf(UnauthenticatedError);
    }
  });

  it('refuses to run in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(() => createTestSignIn()).toThrow(/production/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
