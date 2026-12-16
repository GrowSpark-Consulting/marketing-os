/**
 * The Clerk adapter with Clerk's real `verifyToken` (not the test seam), networkless: tokens are
 * signed here with a locally generated RSA key whose PEM public key is passed as `jwtKey`, exactly
 * how CLERK_JWT_KEY works. Never calls Clerk. Only the profile lookup uses the test seam.
 *
 * Pins the checks the API relies on: authorized party (azp), expiry, signature, session status.
 * Regression (16 Dec): a token minted by the Backend API (sessions.createSession + getToken) has no
 * `azp`, because no browser origin made it; the adapter must refuse it, not accept it.
 */
import { createSign, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { UnauthenticatedError } from '../errors.js';
import { createClerkSignIn } from './clerk.js';

const ORIGIN = 'http://localhost:3000';

function keyPair() {
  return generateKeyPairSync('rsa', { modulusLength: 2048 });
}

const trusted = keyPair();
const untrusted = keyPair();
const jwtKey = trusted.publicKey.export({ type: 'spki', format: 'pem' }).toString();

/**
 * Header of a real Clerk session token: `cat` is Clerk's session-token category (in @clerk/backend
 * 3.39, JWT_CATEGORY_SESSION_TOKEN); verifyToken refuses other categories.
 */
const HEADER = { alg: 'RS256', typ: 'JWT', kid: 'ins_test', cat: 'cl_B7d4PD111AAA' };

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

function sign(claims: Record<string, unknown>, privateKey = trusted.privateKey): string {
  const input = `${b64(HEADER)}.${b64(claims)}`;
  const signature = createSign('RSA-SHA256').update(input).sign(privateKey).toString('base64url');
  return `${input}.${signature}`;
}

function claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    sub: 'user_123',
    sid: 'sess_123',
    iss: 'https://example.clerk.accounts.dev',
    azp: ORIGIN,
    iat: now,
    nbf: now - 5,
    exp: now + 60,
    v: 2,
    fva: [2, -1],
    sts: 'active',
    ...overrides,
  };
}

const adapter = createClerkSignIn({
  secretKey: 'sk_test_never_used_with_jwtKey',
  jwtKey,
  authorizedParties: [ORIGIN],
  fetchProfile: () => Promise.resolve({ email: 'asha@example.com', name: 'Asha' }),
});

/** The provider's reason on the adapter error's cause. */
async function refusalReason(token: string): Promise<string | undefined> {
  const error = await adapter.verifySession(token).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(UnauthenticatedError);
  const cause = (error as Error).cause as { reason?: string } | undefined;
  return cause?.reason;
}

describe('Clerk adapter with the real verifyToken (networkless jwtKey)', () => {
  it('accepts a valid token from our web app origin', async () => {
    const session = await adapter.verifySession(sign(claims()));
    expect(session).toMatchObject({
      provider: 'clerk',
      providerUserId: 'user_123',
      email: 'asha@example.com',
    });
    expect(session.lastSignInAt).toBeInstanceOf(Date);
  });

  it('refuses a token without azp (e.g. minted by the Backend API, no browser origin)', async () => {
    const { azp: _azp, ...noAzp } = claims();
    expect(await refusalReason(sign(noAzp))).toBe('token-invalid-authorized-parties');
  });

  it('refuses a token minted for another origin', async () => {
    expect(await refusalReason(sign(claims({ azp: 'https://evil.example' })))).toBe(
      'token-invalid-authorized-parties',
    );
  });

  it('refuses an expired token (beyond the 5 s clock skew)', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(
      await refusalReason(sign(claims({ iat: now - 120, nbf: now - 120, exp: now - 60 }))),
    ).toBe('token-expired');
  });

  it('refuses a token signed with another key', async () => {
    expect(await refusalReason(sign(claims(), untrusted.privateKey))).toBe(
      'token-invalid-signature',
    );
  });

  it('refuses a pending session', async () => {
    await expect(adapter.verifySession(sign(claims({ sts: 'pending' })))).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
  });
});
