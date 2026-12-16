/**
 * Optional MANUAL check of the Clerk adapter against our real Clerk Development instance. Never run
 * by tests or CI. Prints nothing secret: no keys, no tokens.
 *
 *   pnpm auth:clerk-check -- --user-id user_XXXXXXXX
 *
 * Two modes:
 *
 * - `--user-id <Clerk user ID>` (the ID is on the user's page in Clerk Dashboard > Users): creates a
 *   short session with the Backend API, gets its token, checks it, then revokes the session.
 *   A backend-created session has no browser origin, so its token has NO `azp` claim (Clerk sets
 *   `azp` from the Origin of the browser request that minted the token). The API's adapter refuses
 *   such a token, and the check REQUIRES that refusal (it proves the authorized-party check works).
 *   Then a check-only adapter without the authorized-party list (in this script only, never in the
 *   API) verifies everything else: signature, expiry, session status, verified email, name.
 * - `CLERK_CHECK_TOKEN=<session token>`: a token copied from a real browser sign-in on the web app
 *   (it has `azp`). Checked with exactly the API's adapter, all checks included.
 *
 * Reads CLERK_SECRET_KEY (and CLERK_JWT_KEY if set) from the root .env. A fresh backend-created
 * session has no factor verification, so "last sign-in" prints as unknown; a browser token shows it.
 */
import { createClerkClient } from '@clerk/backend';
import { loadConfig } from '../config.js';
import type { VerifiedSession } from './adapter.js';
import { createClerkSignIn } from './clerk.js';

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function main(): Promise<number> {
  const config = loadConfig();
  const secretKey = config.clerk.secretKey;
  if (secretKey === undefined) {
    out('CLERK_SECRET_KEY is not set in .env. Paste the Development keys first.');
    return 1;
  }
  const adapter = createClerkSignIn({
    secretKey,
    jwtKey: config.clerk.jwtKey,
    authorizedParties: config.corsOrigins,
  });
  out(
    `Verification: ${config.clerk.jwtKey === undefined ? 'JWKS via secret key' : 'networkless (CLERK_JWT_KEY)'}`,
  );

  const browserToken = process.env.CLERK_CHECK_TOKEN;
  if (browserToken !== undefined && browserToken !== '') {
    out('Checking CLERK_CHECK_TOKEN with the API adapter (all checks, including azp)...');
    printSession(await adapter.verifySession(browserToken));
    return 0;
  }

  const userId = argument('--user-id');
  if (userId === undefined) {
    out('Pass --user-id <Clerk user ID> (or set CLERK_CHECK_TOKEN).');
    return 1;
  }
  const clerk = createClerkClient({ secretKey });
  const session = await clerk.sessions.createSession({ userId });
  try {
    const token = (await clerk.sessions.getToken(session.id)).jwt;
    out('Created a test session and fetched its token (not printed).');

    // 1. The API adapter must refuse a token without a browser origin (no azp).
    const refusal = await adapter.verifySession(token).then(
      () => undefined,
      (error: unknown) => error,
    );
    const reason = providerReason(refusal);
    if (reason !== 'token-invalid-authorized-parties') {
      out(
        refusal === undefined
          ? 'FAIL: the API adapter accepted a token without azp; the authorized-party check is not working.'
          : `FAIL: expected the authorized-party refusal, got: ${describe(refusal)}`,
      );
      return 1;
    }
    out('OK  authorized-party check: a token without a browser origin (no azp) is refused.');

    // 2. Everything else, with a check-only adapter that has no authorized-party list.
    const checkOnly = createClerkSignIn({
      secretKey,
      jwtKey: config.clerk.jwtKey,
      authorizedParties: [],
    });
    printSession(await checkOnly.verifySession(token));
    out('For the azp check with a real origin, run again with CLERK_CHECK_TOKEN from the web app.');
    return 0;
  } finally {
    await clerk.sessions.revokeSession(session.id);
    out('Revoked the test session.');
  }
}

function printSession(result: VerifiedSession): void {
  out('OK  signature, expiry, session status and verified email:');
  out(`  provider         ${result.provider}`);
  out(`  provider user ID ${result.providerUserId}`);
  out(`  email (verified) ${result.email}`);
  out(`  name             ${result.name ?? '(none)'}`);
  out(
    `  last sign-in     ${result.lastSignInAt?.toISOString() ?? '(unknown: no factor verified in this session)'}`,
  );
}

/** The provider's reason code on our error's cause (e.g. token-invalid-authorized-parties). */
function providerReason(error: unknown): string | undefined {
  const cause: unknown = error instanceof Error ? error.cause : undefined;
  const reason: unknown =
    cause instanceof Error ? (cause as { reason?: unknown }).reason : undefined;
  return typeof reason === 'string' ? reason : undefined;
}

/** Name, message and the provider's reason: codes and claim values only, never keys or tokens. */
function describe(error: unknown): string {
  const err = error instanceof Error ? error : new Error(String(error));
  const cause: unknown = err.cause;
  const detail =
    cause instanceof Error
      ? ` (cause: ${cause.name} ${providerReason(err) ?? ''}: ${cause.message})`
      : '';
  return `${err.name}: ${err.message}${detail}`;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    out(`Check failed: ${describe(error)}`);
    process.exit(1);
  },
);
