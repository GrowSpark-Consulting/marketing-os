import { describe, expect, it } from 'vitest';
import {
  assertTestEmail,
  E2eConfigError,
  missingFor,
  parseTestUsers,
  readE2eEnv,
  skipReason,
  type EnvSource,
} from './env';

// Placeholder values only: shaped like the real ones, valid nowhere.
const USERS =
  'owner=o+clerk_test@example.test,admin=a+clerk_test@example.test,editor=e+clerk_test@example.test,' +
  'viewer=v+clerk_test@example.test,ownerB=b+clerk_test@example.test';
const BUSINESS_ID = '0193f2a4-7c1e-7d40-8a52-6f1c2b3d4e5f';

const COMPLETE: EnvSource = {
  PLAYWRIGHT_BASE_URL: 'https://web.example.test/',
  CLERK_PUBLISHABLE_KEY: 'pk_test_fake',
  CLERK_SECRET_KEY: 'sk_test_fake',
  STAGING_TEST_USERS: USERS,
  E2E_BUSINESS_ID: BUSINESS_ID,
  E2E_API_URL: 'https://api.example.test',
  E2E_INVITATION_URL: 'https://web.example.test/invitations/accept#token=abc.def',
};

describe('readE2eEnv: missing configuration', () => {
  it('defaults the base URL and reports every missing Clerk variable', () => {
    const env = readE2eEnv({});
    expect(env.baseURL).toBe('http://localhost:3000');
    expect(env.clerk.missing).toEqual([
      'CLERK_PUBLISHABLE_KEY (or NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY)',
      'CLERK_SECRET_KEY (or CLERK_TESTING_TOKEN)',
    ]);
    expect(env.users).toEqual({});
    expect(env.businessId).toBeUndefined();
    expect(env.apiUrl).toBeUndefined();
    expect(env.invitationUrl).toBeUndefined();
  });

  it('treats blank values as missing', () => {
    const env = readE2eEnv({
      CLERK_SECRET_KEY: '  ',
      E2E_BUSINESS_ID: '',
      STAGING_TEST_USERS: ' ',
    });
    expect(env.clerk.missing).toContain('CLERK_SECRET_KEY (or CLERK_TESTING_TOKEN)');
    expect(env.businessId).toBeUndefined();
    expect(env.users).toEqual({});
  });

  it('accepts the Next.js publishable key and a testing token instead of the secret key', () => {
    const env = readE2eEnv({
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_fake',
      CLERK_TESTING_TOKEN: 'placeholder',
    });
    expect(env.clerk.missing).toEqual([]);
    expect(env.clerk.publishableKey).toBe('pk_test_fake');
  });

  it('names every missing variable in the skip reason', () => {
    const env = readE2eEnv({});
    expect(
      skipReason(env, [
        { kind: 'seat', seat: 'owner' },
        { kind: 'api' },
        { kind: 'business' },
        { kind: 'invitation' },
      ]),
    ).toBe(
      'Set CLERK_PUBLISHABLE_KEY (or NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY), CLERK_SECRET_KEY (or CLERK_TESTING_TOKEN), ' +
        'STAGING_TEST_USERS seat "owner", E2E_API_URL (staging API pending: Render), E2E_BUSINESS_ID, E2E_INVITATION_URL.',
    );
  });

  it('reports only the seat when Clerk is configured', () => {
    const env = readE2eEnv({ ...COMPLETE, STAGING_TEST_USERS: 'owner=o+clerk_test@example.test' });
    expect(missingFor(env, [{ kind: 'seat', seat: 'owner' }])).toEqual([]);
    expect(missingFor(env, [{ kind: 'seat', seat: 'viewer' }])).toEqual([
      'STAGING_TEST_USERS seat "viewer"',
    ]);
  });

  it('has nothing missing for a complete configuration', () => {
    const env = readE2eEnv(COMPLETE);
    expect(env.baseURL).toBe('https://web.example.test');
    expect(
      skipReason(env, [
        { kind: 'clerk' },
        { kind: 'seat', seat: 'ownerB' },
        { kind: 'api' },
        { kind: 'business' },
        { kind: 'invitation' },
      ]),
    ).toBeUndefined();
  });
});

describe('readE2eEnv: malformed configuration fails instead of skipping', () => {
  it.each([
    ['E2E_BUSINESS_ID', { E2E_BUSINESS_ID: 'staging-a' }, /E2E_BUSINESS_ID must be the UUID/],
    ['E2E_API_URL', { E2E_API_URL: 'localhost:4000' }, /E2E_API_URL must be an absolute/],
    ['PLAYWRIGHT_BASE_URL', { PLAYWRIGHT_BASE_URL: 'ftp://x.test' }, /PLAYWRIGHT_BASE_URL/],
    [
      'E2E_INVITATION_URL without a token',
      { E2E_INVITATION_URL: 'https://web.example.test/invitations/accept?token=abc' },
      /must be an invitation link/,
    ],
  ])('rejects a malformed %s', (_name, env, message) => {
    expect(() => readE2eEnv(env)).toThrow(E2eConfigError);
    expect(() => readE2eEnv(env)).toThrow(message);
  });

  it.each([
    ['publishable', { CLERK_PUBLISHABLE_KEY: 'pk_live_fake' }],
    ['secret', { CLERK_SECRET_KEY: 'sk_live_fake' }],
  ])('refuses a production Clerk %s key', (_kind, env) => {
    expect(() => readE2eEnv(env)).toThrow(/development instance/);
  });
});

describe('parseTestUsers', () => {
  it('reads every seat, trimming and lower-casing emails', () => {
    expect(
      parseTestUsers(` owner = O+clerk_test@Example.test , ownerB=b+clerk_test@example.test`),
    ).toEqual({ owner: 'o+clerk_test@example.test', ownerB: 'b+clerk_test@example.test' });
    expect(Object.keys(parseTestUsers(USERS))).toEqual([
      'owner',
      'admin',
      'editor',
      'viewer',
      'ownerB',
    ]);
  });

  it('ignores empty entries', () => {
    expect(parseTestUsers('owner=o+clerk_test@example.test,,')).toEqual({
      owner: 'o+clerk_test@example.test',
    });
  });

  it.each([
    ['an unknown seat', 'boss=x+clerk_test@example.test', /unknown seat "boss"/],
    ['a seat without an email', 'owner=', /seat "owner" has no email/],
    ['a seat without "="', 'owner', /seat "owner" has no email/],
    [
      'a seat listed twice',
      'owner=a+clerk_test@example.test,owner=b+clerk_test@example.test',
      /listed twice/,
    ],
    [
      'two seats sharing an email',
      'owner=a+clerk_test@example.test,admin=A+clerk_test@example.test',
      /different email/,
    ],
    ['a real (non-test) email', 'owner=someone@example.test', /\+clerk_test subaddress/],
  ])('rejects %s', (_case, raw, message) => {
    expect(() => parseTestUsers(raw)).toThrow(message);
  });
});

describe('assertTestEmail', () => {
  it('accepts a +clerk_test address', () => {
    expect(() => {
      assertTestEmail('mos-x+clerk_test@example.test', 'email');
    }).not.toThrow();
  });

  it.each(['plain@example.test', 'x@example+clerk_test.test', '+clerk_test', 'x+clerk_test@'])(
    'rejects %s',
    (email) => {
      expect(() => {
        assertTestEmail(email, 'email');
      }).toThrow(E2eConfigError);
    },
  );
});
