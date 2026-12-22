import type { Page } from '@playwright/test';
import { expect, signedInAs, test } from './support/fixtures';
import { API_TIMEOUT, createBusiness, testBusinessName } from './support/pages';

/**
 * Week 2 Day 14 staging end-to-end suite (DEV-B plan, Week 2 exit gate): onboarding, Brain,
 * contacts and media on staging, each in a new test business so the seeded "[test] Staging A"
 * stays as `pnpm staging:seed` left it. Same seats and variables as the Week 1 smoke suite
 * (apps/web/.env.example, docs/staging-handoff-dev-b.md); a test whose variables are missing is
 * skipped and names them.
 *
 * Not covered here, because Developer A's routes are not live yet: contact import and export
 * (Week 2 day 12) and Meta connect (day 13).
 */

/** A smallest valid PNG (1 × 1, transparent), so the upload needs no file on disk. */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** An Indian mobile number unlikely to repeat between runs (the API checks numbers in full). */
function testPhone(): string {
  const tail = String(Date.now() % 100_000).padStart(5, '0');
  return `98400 ${tail}`;
}

/** The page must not scroll sideways at this width (responsive pass, Day 14). */
async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'the page scrolls sideways').toBeLessThanOrEqual(0);
}

test.describe('Week 2: onboarding and Brain', () => {
  signedInAs('owner', { kind: 'api' });

  test('a new business opens the onboarding chat and the Business Brain', async ({ page }) => {
    const name = testBusinessName('onboarding');
    const businessId = await createBusiness(page, name);

    await page.goto(`/b/${businessId}/onboarding`);
    await expect(page.getByRole('heading', { name: `Set up ${name}` })).toBeVisible({
      timeout: API_TIMEOUT,
    });
    await expect(page.getByRole('log', { name: 'Onboarding chat' })).toBeVisible();
    await expect(page.getByRole('progressbar')).toBeVisible();

    await page.goto(`/b/${businessId}/brain`);
    await expect(page.getByRole('heading', { name: 'Business Brain' })).toBeVisible({
      timeout: API_TIMEOUT,
    });
  });
});

test.describe('Week 2: contacts', () => {
  signedInAs('owner', { kind: 'api' });

  test('adds a contact, records consent and finds it in the consent history', async ({ page }) => {
    const businessId = await createBusiness(page, testBusinessName('contacts'));
    await page.goto(`/b/${businessId}/contacts`);
    await page.getByRole('button', { name: 'Add contact' }).click({ timeout: API_TIMEOUT });

    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill('Day 14 Test Contact');
    await dialog.getByLabel(/Phone/).fill(testPhone());
    await dialog.getByRole('button', { name: 'Save contact' }).click();
    await page.waitForURL(new RegExp(`/b/${businessId}/contacts/[0-9a-f-]{36}$`), {
      timeout: API_TIMEOUT,
    });
    await expect(
      page.getByRole('heading', { level: 1, name: 'Day 14 Test Contact' }),
    ).toBeVisible();

    const wording = `Agreed on a test call ${String(Date.now())}`;
    const form = page.getByRole('form', { name: 'Record consent' });
    await page.getByRole('button', { name: 'Record consent' }).click();
    await form.getByLabel('Channel').selectOption('email');
    await form.getByLabel(/How and when/).fill(wording);
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('listitem', { name: 'Email consent' })).toContainText(
      'Consent given',
      { timeout: API_TIMEOUT },
    );

    await page.getByRole('button', { name: 'Show consent history' }).click();
    await expect(page.getByRole('region', { name: 'Consent history' })).toContainText(wording, {
      timeout: API_TIMEOUT,
    });
  });

  test('opens the Leads view and the tags and custom fields page', async ({ page }) => {
    const businessId = await createBusiness(page, testBusinessName('contact-settings'));
    await page.goto(`/b/${businessId}/contacts`);
    const show = page.getByRole('group', { name: 'Show' });
    await show.getByRole('button', { name: /Leads/ }).click({ timeout: API_TIMEOUT });
    await expect(show.getByRole('button', { name: /Leads/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await page.goto(`/b/${businessId}/contacts/fields`);
    await expect(page.getByRole('heading', { name: 'Tags and custom fields' })).toBeVisible({
      timeout: API_TIMEOUT,
    });
    await expect(page.getByText(/custom fields used/)).toBeVisible();
  });
});

test.describe('Week 2: media library', () => {
  signedInAs('owner', { kind: 'api' });

  test('uploads an image and lists it', async ({ page }) => {
    const businessId = await createBusiness(page, testBusinessName('media'));
    await page.goto(`/b/${businessId}/media`);
    const fileName = `day14-${String(Date.now())}.png`;
    await page
      .getByLabel('Upload files')
      .setInputFiles({ name: fileName, mimeType: 'image/png', buffer: PNG_1X1 });
    await expect(page.getByRole('button', { name: new RegExp(fileName) })).toBeVisible({
      timeout: API_TIMEOUT,
    });
  });
});

test.describe('Week 2: phone width', () => {
  signedInAs('owner', { kind: 'api' });
  test.use({ viewport: { width: 375, height: 800 } });

  test('Week 2 pages do not scroll sideways at 375 px', async ({ page }) => {
    const businessId = await createBusiness(page, testBusinessName('responsive'));
    for (const path of ['onboarding', 'brain', 'contacts', 'contacts/fields', 'media']) {
      await page.goto(`/b/${businessId}/${path}`);
      await page.waitForLoadState('networkidle');
      await expectNoSidewaysScroll(page);
    }
  });
});
