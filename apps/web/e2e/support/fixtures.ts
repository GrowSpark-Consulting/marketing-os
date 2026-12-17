import path from 'node:path';
import { setupClerkTestingToken } from '@clerk/testing/playwright';
import { test as base, type Browser, type BrowserContext } from '@playwright/test';
import { readE2eEnv, skipReason, type Requirement, type Seat } from './env';

/** Validated once per worker; a malformed variable fails the run here (see env.ts). */
export const e2e = readE2eEnv(process.env);

/**
 * Signed-in browser state per seat, written by auth.setup.ts and reused by every test, so each seat
 * signs in once per run. Git-ignored: it holds live session cookies.
 */
export function authFile(seat: Seat): string {
  return path.join(import.meta.dirname, '..', '.auth', `${seat}.json`);
}

/** Routes Clerk's Frontend API through the testing token (set by clerkSetup in global-setup.ts). */
async function withTestingToken(context: BrowserContext) {
  if (process.env.CLERK_FAPI) await setupClerkTestingToken({ context });
}

export const test = base.extend<{ clerkTestingToken: undefined }>({
  clerkTestingToken: [
    async ({ context }, use) => {
      await withTestingToken(context);
      await use(undefined);
    },
    { auto: true },
  ],
});

export { expect } from '@playwright/test';

/** Skips the enclosing describe (or test) unless everything in `requirements` is configured. */
export function requires(...requirements: Requirement[]) {
  const reason = skipReason(e2e, requirements);
  test.skip(reason !== undefined, reason ?? '');
}

/**
 * Runs the enclosing describe as `seat`, from that seat's saved sign-in. Each test still gets its
 * own fresh browser context, so no test sees another test's cookies or storage.
 */
export function signedInAs(seat: Seat, ...requirements: Requirement[]) {
  requires({ kind: 'seat', seat }, ...requirements);
  test.use({ storageState: authFile(seat) });
}

/** A second, separate browser session for `seat` inside one test (e.g. the invitee). */
export async function newSeatContext(browser: Browser, seat: Seat): Promise<BrowserContext> {
  const context = await browser.newContext({ storageState: authFile(seat) });
  await withTestingToken(context);
  return context;
}

/** The seat's email; only call after `requires`/`signedInAs` has checked it is set. */
export function seatEmail(seat: Seat): string {
  const email = e2e.users[seat];
  if (email === undefined) throw new Error(`No email for seat "${seat}" (checked by requires()).`);
  return email;
}

/** The "[test] Staging A" ID; only call after `requires({ kind: 'business' })`. */
export function stagingBusinessId(): string {
  if (e2e.businessId === undefined) throw new Error('E2E_BUSINESS_ID is not set.');
  return e2e.businessId;
}
