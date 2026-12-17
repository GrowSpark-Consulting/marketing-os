/**
 * Playwright smoke-suite configuration, read from environment variables only (CLAUDE.md rule 14:
 * no credentials in the repository). Pure functions with no Playwright import, so they are unit
 * tested in Vitest (`env.test.ts`).
 *
 * A variable that is missing makes the tests that need it skip, with the variable named in the
 * reason. A variable that is set but malformed is a configuration error and fails the run: a typo
 * must never turn into a silently skipped test.
 */

/** The five Clerk test users from docs/staging-handoff-dev-b.md, by seat. */
export const SEATS = ['owner', 'admin', 'editor', 'viewer', 'ownerB'] as const;
export type Seat = (typeof SEATS)[number];

/** Same variable and format as `pnpm staging:seed`: "owner=a+clerk_test@x.com,admin=…". */
export const TEST_USERS_VAR = 'STAGING_TEST_USERS';

/** Business names the suite creates start with this, so `pnpm staging:cleanup` removes them. */
export const TEST_BUSINESS_PREFIX = '[test]';

export class E2eConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'E2eConfigError';
  }
}

export type EnvSource = Readonly<Record<string, string | undefined>>;

export type E2eEnv = {
  baseURL: string;
  clerk: {
    publishableKey: string | undefined;
    /** Names of the Clerk variables still missing; empty when Clerk sign-in can run. */
    missing: string[];
  };
  users: Partial<Record<Seat, string>>;
  /** "[test] Staging A", as printed by `pnpm staging:seed`. Never guessed. */
  businessId: string | undefined;
  /** The API the web build under test talks to. Unset: API-backed tests skip. */
  apiUrl: string | undefined;
  /** An invitation link sent to the `ownerB` seat (from the email, or the local API's log). */
  invitationUrl: string | undefined;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_BASE_URL = 'http://localhost:3000';

function value(env: EnvSource, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw === undefined || raw === '' ? undefined : raw;
}

/**
 * Clerk test emails carry the `+clerk_test` subaddress: no real email is sent and Clerk accepts its
 * fixed test code. Refusing any other address keeps the suite from ever signing in a real person.
 */
export function assertTestEmail(email: string, label: string): void {
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1 || !email.slice(0, at).includes('+clerk_test')) {
    throw new E2eConfigError(
      `${label} must be a Clerk test email with the +clerk_test subaddress (got "${email}").`,
    );
  }
}

/** Parses STAGING_TEST_USERS. Seats may be left out (their tests skip); unknown seats may not. */
export function parseTestUsers(raw: string | undefined): Partial<Record<Seat, string>> {
  const users: Partial<Record<Seat, string>> = {};
  if (raw === undefined || raw.trim() === '') return users;

  for (const part of raw.split(',')) {
    if (part.trim() === '') continue;
    const separator = part.indexOf('=');
    const seat = (separator === -1 ? part : part.slice(0, separator)).trim();
    const email =
      separator === -1
        ? ''
        : part
            .slice(separator + 1)
            .trim()
            .toLowerCase();
    if (!(SEATS as readonly string[]).includes(seat)) {
      throw new E2eConfigError(
        `${TEST_USERS_VAR} has an unknown seat "${seat}"; seats are ${SEATS.join(', ')}.`,
      );
    }
    const known = seat as Seat;
    if (email === '') throw new E2eConfigError(`${TEST_USERS_VAR}: seat "${seat}" has no email.`);
    if (users[known] !== undefined) {
      throw new E2eConfigError(`${TEST_USERS_VAR}: seat "${seat}" is listed twice.`);
    }
    assertTestEmail(email, `${TEST_USERS_VAR} seat "${seat}"`);
    users[known] = email;
  }

  const emails = Object.values(users);
  if (new Set(emails).size !== emails.length) {
    throw new E2eConfigError(`${TEST_USERS_VAR}: every seat needs a different email.`);
  }
  return users;
}

function parseHttpUrl(raw: string | undefined, name: string): string | undefined {
  if (raw === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new E2eConfigError(`${name} must be an absolute http(s) URL (got "${raw}").`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new E2eConfigError(`${name} must be an absolute http(s) URL (got "${raw}").`);
  }
  return raw.replace(/\/+$/, '');
}

function readClerk(env: EnvSource): E2eEnv['clerk'] {
  const publishableKey =
    value(env, 'CLERK_PUBLISHABLE_KEY') ?? value(env, 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY');
  const secretKey = value(env, 'CLERK_SECRET_KEY');
  const testingToken = value(env, 'CLERK_TESTING_TOKEN');

  // Testing tokens exist only on development instances; the test users live in the Development
  // instance (handoff). A production key here is always a mistake.
  if (publishableKey?.startsWith('pk_live_') || secretKey?.startsWith('sk_live_')) {
    throw new E2eConfigError(
      'The smoke suite only runs against a Clerk development instance (pk_test_/sk_test_ keys).',
    );
  }

  const missing: string[] = [];
  if (publishableKey === undefined) {
    missing.push('CLERK_PUBLISHABLE_KEY (or NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY)');
  }
  if (secretKey === undefined && testingToken === undefined) {
    missing.push('CLERK_SECRET_KEY (or CLERK_TESTING_TOKEN)');
  }
  return { publishableKey, missing };
}

/** Reads and validates the whole configuration. Throws E2eConfigError on a malformed value. */
export function readE2eEnv(env: EnvSource): E2eEnv {
  const businessId = value(env, 'E2E_BUSINESS_ID');
  if (businessId !== undefined && !UUID.test(businessId)) {
    throw new E2eConfigError(
      `E2E_BUSINESS_ID must be the UUID that \`pnpm staging:seed\` printed for "[test] Staging A" (got "${businessId}").`,
    );
  }

  const invitationUrl = parseHttpUrl(value(env, 'E2E_INVITATION_URL'), 'E2E_INVITATION_URL');
  if (invitationUrl !== undefined) {
    const url = new URL(invitationUrl);
    if (url.pathname !== '/invitations/accept' || !url.hash.startsWith('#token=')) {
      throw new E2eConfigError(
        'E2E_INVITATION_URL must be an invitation link: <web app>/invitations/accept#token=….',
      );
    }
  }

  return {
    baseURL:
      parseHttpUrl(value(env, 'PLAYWRIGHT_BASE_URL'), 'PLAYWRIGHT_BASE_URL') ?? DEFAULT_BASE_URL,
    clerk: readClerk(env),
    users: parseTestUsers(value(env, TEST_USERS_VAR)),
    businessId,
    apiUrl: parseHttpUrl(value(env, 'E2E_API_URL'), 'E2E_API_URL'),
    invitationUrl,
  };
}

/** What a test needs before it can run. */
export type Requirement =
  | { kind: 'clerk' }
  | { kind: 'seat'; seat: Seat }
  | { kind: 'api' }
  | { kind: 'business' }
  | { kind: 'invitation' };

/** The variables still missing for `requirements`; empty when the test can run. */
export function missingFor(env: E2eEnv, requirements: readonly Requirement[]): string[] {
  const missing = new Set<string>();
  for (const requirement of requirements) {
    switch (requirement.kind) {
      case 'clerk':
        env.clerk.missing.forEach((name) => missing.add(name));
        break;
      case 'seat':
        env.clerk.missing.forEach((name) => missing.add(name));
        if (env.users[requirement.seat] === undefined) {
          missing.add(`${TEST_USERS_VAR} seat "${requirement.seat}"`);
        }
        break;
      case 'api':
        if (env.apiUrl === undefined) missing.add('E2E_API_URL (staging API pending: Render)');
        break;
      case 'business':
        if (env.businessId === undefined) missing.add('E2E_BUSINESS_ID');
        break;
      case 'invitation':
        if (env.invitationUrl === undefined) missing.add('E2E_INVITATION_URL');
        break;
    }
  }
  return [...missing];
}

/** A skip reason naming every missing variable, or undefined when nothing is missing. */
export function skipReason(env: E2eEnv, requirements: readonly Requirement[]): string | undefined {
  const missing = missingFor(env, requirements);
  return missing.length === 0 ? undefined : `Set ${missing.join(', ')}.`;
}
