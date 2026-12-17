import { expect, test, type Page } from '@playwright/test';

/**
 * Week 1 Day 7 staging smoke suite (Frontend Plan, day 7):
 * 1. Sign in
 * 2. Create business
 * 3. Invite and accept
 * 4. Approve a test item
 *
 * All credentials and staging URLs come from environment variables—never hard-code secrets or
 * staging URLs in the repository. Tests skip cleanly when staging credentials are not set.
 */

const ownerEmail = process.env.E2E_OWNER_EMAIL;
const ownerPassword = process.env.E2E_OWNER_PASSWORD;
const inviteeEmail = process.env.E2E_INVITEE_EMAIL;
const inviteePassword = process.env.E2E_INVITEE_PASSWORD;
const invitationUrl = process.env.E2E_INVITATION_URL;
const stagingBusinessId = process.env.E2E_BUSINESS_ID;

async function signInWithClerk(page: Page, email: string, password: string) {
  await page.goto('/sign-in');
  const emailInput = page.getByLabel(/email address/i);
  await emailInput.fill(email);
  await page.getByRole('button', { name: /^continue$/i }).click();

  const passwordInput = page.getByLabel(/password/i);
  await passwordInput.fill(password);
  await page.getByRole('button', { name: /^continue$/i }).click();

  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 20_000 });
}

test.describe.serial('Week 1 staging smoke suite', () => {
  test.skip(!ownerEmail || !ownerPassword, 'Set E2E_OWNER_EMAIL and E2E_OWNER_PASSWORD.');

  test('1. Sign in and reach authenticated app', async ({ page }) => {
    if (!ownerEmail || !ownerPassword) return;
    await signInWithClerk(page, ownerEmail, ownerPassword);
    await expect(page).not.toHaveURL(/\/sign-in/);
  });

  test('2. Create a business and verify business context', async ({ page }) => {
    if (!ownerEmail || !ownerPassword) return;
    await signInWithClerk(page, ownerEmail, ownerPassword);

    const businessName = `Smoke Test ${Date.now()}`;
    await page.goto('/businesses/new');
    await page.getByLabel(/business name/i).fill(businessName);
    await page.getByRole('button', { name: /create business/i }).click();

    await page.waitForURL(/\/b\/[^/]+/, { timeout: 20_000 });
    await expect(page.getByRole('heading', { name: businessName })).toBeVisible();
    await expect(page.getByRole('region', { name: 'AI usage' })).toBeVisible();
  });

  test('3. Invite teammate and accept invitation', async ({ page, browser }) => {
    test.skip(
      !ownerEmail || !ownerPassword || !inviteeEmail || !stagingBusinessId,
      'Set E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD, E2E_INVITEE_EMAIL, and E2E_BUSINESS_ID.',
    );
    if (!ownerEmail || !ownerPassword || !inviteeEmail || !stagingBusinessId) return;
    await signInWithClerk(page, ownerEmail, ownerPassword);

    await page.goto(`/b/${stagingBusinessId}/settings/team`);
    await page.getByRole('button', { name: /invite member/i }).click();
    await page.getByLabel(/email/i).fill(inviteeEmail);
    await page.getByRole('button', { name: /send invitation/i }).click();
    await expect(page.getByText(inviteeEmail)).toBeVisible();

    test.skip(
      !invitationUrl || !inviteePassword,
      'Set E2E_INVITATION_URL and E2E_INVITEE_PASSWORD to verify acceptance.',
    );
    if (!invitationUrl || !inviteePassword) return;
    const inviteeContext = await browser.newContext();
    const inviteePage = await inviteeContext.newPage();
    try {
      await signInWithClerk(inviteePage, inviteeEmail, inviteePassword);
      await inviteePage.goto(invitationUrl);
      await inviteePage.getByRole('button', { name: /accept invitation/i }).click();
      await inviteePage.waitForURL(/\/b\/[^/]+/, { timeout: 20_000 });
    } finally {
      await inviteeContext.close();
    }
  });

  test('4. Open Approvals inbox and approve a pending test item', async ({ page }) => {
    test.skip(
      !ownerEmail || !ownerPassword || !stagingBusinessId,
      'Set E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD, and E2E_BUSINESS_ID.',
    );
    if (!ownerEmail || !ownerPassword || !stagingBusinessId) return;
    await signInWithClerk(page, ownerEmail, ownerPassword);

    await page.goto(`/b/${stagingBusinessId}/approvals`);
    await expect(page.getByRole('heading', { name: 'Approvals' })).toBeVisible();

    const approveButton = page.getByRole('button', { name: 'Approve' }).first();
    const hasPending = (await approveButton.count()) > 0;
    test.skip(!hasPending, 'No pending staging test approval available to approve.');

    await approveButton.click();
    await expect(page.getByText('Approval approved')).toBeVisible({ timeout: 15_000 });
  });
});
