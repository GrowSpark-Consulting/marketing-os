/**
 * Optional MANUAL check of the Clerk adapter against our real Clerk Development instance. Never run
 * by tests or CI. Prints nothing secret: no keys, no tokens.
 *
 *   pnpm auth:clerk-check -- --user-id user_XXXXXXXX
 *
 * 1. Reads CLERK_SECRET_KEY (and CLERK_JWT_KEY if set) from the root .env.
 * 2. Creates a short session for that Clerk user with the Backend API and gets its session token.
 *    (Alternatively set CLERK_CHECK_TOKEN to a session token copied from the web app.)
 * 3. Verifies the token with the same adapter the API uses and prints what it returns.
 * 4. Revokes the session it created.
 *
 * The user ID is on the user's page in the Clerk Dashboard (Users). A fresh backend-created session
 * usually has no factor verification yet, so "last sign-in" may print as unknown; a token copied
 * from a real browser sign-in shows the time.
 */
import { createClerkClient } from '@clerk/backend';
import { loadConfig } from '../config.js';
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

  let token = process.env.CLERK_CHECK_TOKEN;
  let sessionId: string | undefined;
  const clerk = createClerkClient({ secretKey });
  if (token === undefined || token === '') {
    const userId = argument('--user-id');
    if (userId === undefined) {
      out('Pass --user-id <Clerk user ID> (or set CLERK_CHECK_TOKEN).');
      return 1;
    }
    const session = await clerk.sessions.createSession({ userId });
    sessionId = session.id;
    token = (await clerk.sessions.getToken(session.id)).jwt;
    out('Created a test session and fetched its token (not printed).');
  }

  try {
    const result = await adapter.verifySession(token);
    out('Session verified:');
    out(`  provider         ${result.provider}`);
    out(`  provider user ID ${result.providerUserId}`);
    out(`  email (verified) ${result.email}`);
    out(`  name             ${result.name ?? '(none)'}`);
    out(
      `  last sign-in     ${result.lastSignInAt?.toISOString() ?? '(unknown: no factor verified in this session)'}`,
    );
    return 0;
  } finally {
    if (sessionId !== undefined) {
      await clerk.sessions.revokeSession(sessionId);
      out('Revoked the test session.');
    }
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    // Only the error's name and message; never a request dump that could hold a key.
    const err = error instanceof Error ? error : new Error(String(error));
    out(`Check failed: ${err.name}: ${err.message}`);
    process.exit(1);
  },
);
