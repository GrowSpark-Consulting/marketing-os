import { clerk } from '@clerk/testing/playwright';
import {
  ClerkSignInError,
  PROTECTED_PAGE,
  signedInEmail,
  signInWithEmailCode,
} from './support/clerk';
import { E2eConfigError } from './support/env';
import { API_TIMEOUT, openPendingApprovals } from './support/pages';
import {
  expect,
  requires,
  seatEmail,
  signedInAs,
  stagingBusinessId,
  test,
} from './support/fixtures';

/**
 * Authentication and access failures. The first group needs only Clerk and the web app, so it runs
 * against the staging web app today; the second needs the API (Render, week of 21 Dec 2026).
 */

test.describe('Sign-in failures (Clerk only)', () => {
  test('the helper refuses a non-test email before contacting Clerk', async ({ page }) => {
    await expect(
      signInWithEmailCode(page, 'someone@example.com', 'a real address'),
    ).rejects.toThrow(E2eConfigError);
    expect(page.url()).toBe('about:blank');
  });

  test('a signed-out visitor to a protected page is sent to sign-in', async ({ page }) => {
    requires({ kind: 'clerk' });
    await page.goto(PROTECTED_PAGE);
    await expect(page).toHaveURL(/\/sign-in/);
  });

  test('a wrong email code is rejected and no session is created', async ({ page }) => {
    requires({ kind: 'seat', seat: 'viewer' });
    await page.goto('/sign-in');
    await clerk.loaded({ page });

    const errorCode = await page.evaluate(async (identifier) => {
      const signIn = window.Clerk.client?.signIn;
      if (!signIn) return 'no_client';
      const created = await signIn.create({ identifier });
      const factor = created.supportedFirstFactors?.find((f) => f.strategy === 'email_code');
      if (!factor || !('emailAddressId' in factor)) return 'email_code_not_enabled';
      await created.prepareFirstFactor({
        strategy: 'email_code',
        emailAddressId: factor.emailAddressId,
      });
      try {
        // Six digits that are not Clerk's test code.
        await created.attemptFirstFactor({ strategy: 'email_code', code: '000000' });
        return 'accepted';
      } catch (error) {
        const errors = (error as { errors?: { code?: string }[] }).errors;
        return errors?.[0]?.code ?? 'unknown_error';
      }
    }, seatEmail('viewer'));

    expect(errorCode).toBe('form_code_incorrect');
    expect(await signedInEmail(page)).toBeNull();
    await page.goto(PROTECTED_PAGE);
    await expect(page).toHaveURL(/\/sign-in/);
  });

  test('an email with no Clerk account cannot sign in', async ({ page }) => {
    requires({ kind: 'seat', seat: 'viewer' });
    const domain = seatEmail('viewer').split('@')[1] ?? 'example.com';
    const unknown = `mos-e2e-unknown-${String(Date.now())}+clerk_test@${domain}`;

    await expect(signInWithEmailCode(page, unknown, 'an unknown test email')).rejects.toThrow(
      ClerkSignInError,
    );
    expect(await signedInEmail(page)).toBeNull();
  });
});

test.describe('Another business is not found (API)', () => {
  signedInAs('ownerB', { kind: 'api' }, { kind: 'business' });

  test('the Owner of Staging B sees the neutral page for Staging A', async ({ page }) => {
    await page.goto(`/b/${stagingBusinessId()}`);
    await expect(
      page.getByRole('heading', { name: 'You do not have access to this business' }),
    ).toBeVisible({ timeout: API_TIMEOUT });
  });
});

test.describe('Viewer cannot invite (API)', () => {
  signedInAs('viewer', { kind: 'api' }, { kind: 'business' });

  test('the team page has no invite button for a Viewer', async ({ page }) => {
    await page.goto(`/b/${stagingBusinessId()}/settings/team`);
    await expect(page.getByRole('heading', { name: 'Pending invitations' })).toBeVisible({
      timeout: API_TIMEOUT,
    });
    await expect(page.getByRole('button', { name: 'Invite teammate' })).toHaveCount(0);
  });
});

test.describe('Editor cannot approve (API)', () => {
  signedInAs('editor', { kind: 'api' }, { kind: 'business' });

  test('the Approvals inbox offers no Approve button to an Editor', async ({ page }) => {
    await openPendingApprovals(page, stagingBusinessId());
    await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  });
});
