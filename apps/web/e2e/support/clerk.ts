import { clerk } from '@clerk/testing/playwright';
import type { Page } from '@playwright/test';
import { assertTestEmail } from './env';

/**
 * Clerk email-code sign-in for the smoke suite, through `@clerk/testing` (D1).
 *
 * `clerk.signIn` with the `email_code` strategy drives Clerk's own sign-in API in the page: it
 * prepares an email code for a `+clerk_test` address and submits Clerk's fixed test code, so neither
 * the code nor a password appears in this repository. It also installs the testing token that lets
 * automated browsers past Clerk's bot protection; `clerkSetup()` (global-setup.ts) fetches that
 * token first.
 */

/** Any page that loads Clerk without needing a session. */
const CLERK_PAGE = '/sign-in';
/** A page that `auth.protect()` guards on the server; reachable without the API. */
export const PROTECTED_PAGE = '/businesses/new';

export class ClerkSignInError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ClerkSignInError';
  }
}

/** The signed-in user's primary email in this page, or null without a session. */
export async function signedInEmail(page: Page): Promise<string | null> {
  await clerk.loaded({ page });
  return page.evaluate(
    () => window.Clerk.user?.primaryEmailAddress?.emailAddress.toLowerCase() ?? null,
  );
}

/**
 * Signs `email` in with the email-code strategy and checks that the session is real: Clerk knows the
 * user in the browser, and the server lets the browser into a protected page. `label` (the seat)
 * names the user in errors.
 */
export async function signInWithEmailCode(page: Page, email: string, label: string) {
  assertTestEmail(email, label);
  await page.goto(CLERK_PAGE);
  try {
    await clerk.signIn({ page, signInParams: { strategy: 'email_code', identifier: email } });
  } catch (error) {
    throw new ClerkSignInError(`Clerk email-code sign-in failed for ${label}.`, { cause: error });
  }

  // clerk.signIn returns without signing in when Clerk has no client yet, so check the outcome.
  await page.goto(PROTECTED_PAGE);
  if (new URL(page.url()).pathname.startsWith('/sign-in')) {
    throw new ClerkSignInError(
      `Clerk email-code sign-in for ${label} did not create a session the server accepts.`,
    );
  }
  const actual = await signedInEmail(page);
  if (actual !== email.toLowerCase()) {
    throw new ClerkSignInError(
      `Clerk email-code sign-in for ${label} ended signed in as ${actual ?? 'nobody'}.`,
    );
  }
}
