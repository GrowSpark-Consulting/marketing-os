import { PROTECTED_PAGE, signedInEmail } from './support/clerk';
import {
  e2e,
  expect,
  newSeatContext,
  requires,
  seatEmail,
  signedInAs,
  stagingBusinessId,
  test,
} from './support/fixtures';
import {
  API_TIMEOUT,
  createBusiness,
  openPendingApprovals,
  testBusinessName,
} from './support/pages';

/**
 * Week 1 Day 7 staging smoke suite (Frontend Plan, day 7):
 * 1. Sign in
 * 2. Create a business
 * 3. Invite a teammate and accept the invitation
 * 4. Approve a test item
 *
 * Users are the Clerk test seats from docs/staging-handoff-dev-b.md, signed in once with the email
 * code by auth.setup.ts. Every value comes from the environment (see apps/web/.env.example); a test
 * whose variables are missing is skipped and names them. Each test is independent: it creates what
 * it needs or uses the seeded "[test] Staging A" (E2E_BUSINESS_ID from `pnpm staging:seed`).
 */

test.describe('1. Sign in', () => {
  signedInAs('owner');

  test('the Owner is signed in and the server accepts the session', async ({ page }) => {
    await page.goto(PROTECTED_PAGE);
    await expect(page).toHaveURL(new RegExp(`${PROTECTED_PAGE}$`));
    expect(await signedInEmail(page)).toBe(seatEmail('owner'));
  });
});

test.describe('2. Create a business', () => {
  signedInAs('owner', { kind: 'api' });

  test('creating a business opens it with the Owner as its member', async ({ page }) => {
    const name = testBusinessName('create');
    await createBusiness(page, name);

    await expect(page.getByRole('heading', { name })).toBeVisible({ timeout: API_TIMEOUT });
    await expect(page.getByRole('region', { name: 'AI usage' })).toBeVisible();
  });
});

test.describe('3. Invite and accept', () => {
  test.describe('invite', () => {
    signedInAs('owner', { kind: 'api' }, { kind: 'seat', seat: 'ownerB' });

    test('the Owner invites the ownerB seat as an Editor', async ({ page }) => {
      // A new business each run, so the invitee is never already a member. Never Staging A: the
      // ownerB seat must stay outside it for the "another business" checks.
      const businessId = await createBusiness(page, testBusinessName('invite'));
      const invitee = seatEmail('ownerB');

      await page.goto(`/b/${businessId}/settings/team`);
      await page.getByRole('button', { name: 'Invite teammate' }).click();
      const dialog = page.getByRole('dialog', { name: 'Invite a teammate' });
      await dialog.getByLabel('Email').fill(invitee);
      await dialog.getByLabel('Role').selectOption('editor');
      await dialog.getByRole('button', { name: 'Send invitation' }).click();

      await expect(page.getByText(`Invitation sent to ${invitee}`)).toBeVisible({
        timeout: API_TIMEOUT,
      });
      await expect(
        page.getByRole('button', { name: `Cancel invitation to ${invitee}` }),
      ).toBeVisible();
    });
  });

  test.describe('accept', () => {
    // The token exists only in the invitation email (or the local API's log with
    // EMAIL_PROVIDER=log); no API response returns it. Copy the link into E2E_INVITATION_URL.
    requires({ kind: 'seat', seat: 'ownerB' }, { kind: 'api' }, { kind: 'invitation' });

    test('the ownerB seat accepts the invitation link', async ({ browser }) => {
      const context = await newSeatContext(browser, 'ownerB');
      try {
        const page = await context.newPage();
        // Open the link on the app under test; the token stays in the fragment.
        const link = new URL(e2e.invitationUrl ?? '');
        await page.goto(`${link.pathname}${link.hash}`);
        await page.getByRole('button', { name: 'Accept invitation' }).click();

        await expect(page.getByRole('heading', { name: /^You joined / })).toBeVisible({
          timeout: API_TIMEOUT,
        });
      } finally {
        await context.close();
      }
    });
  });
});

test.describe('4. Approve a test item', () => {
  signedInAs('owner', { kind: 'api' }, { kind: 'business' });

  test('the Owner approves the seeded pending approval in Staging A', async ({ page }) => {
    const pending = await openPendingApprovals(page, stagingBusinessId());
    test.skip(
      pending === 0,
      'No pending approval in Staging A (each run approves one). Run `pnpm staging:seed` again: it creates a new one when none is pending.',
    );

    await page.getByRole('button', { name: 'Approve' }).first().click();
    await expect(page.getByText('Approval approved')).toBeVisible({ timeout: API_TIMEOUT });
  });
});
