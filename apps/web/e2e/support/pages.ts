import { expect, type Page } from '@playwright/test';
import { TEST_BUSINESS_PREFIX } from './env';

/** API calls go to Render from the browser; allow for a cold start. */
export const API_TIMEOUT = 20_000;

/** A unique business name that `pnpm staging:cleanup` will remove. */
export function testBusinessName(purpose: string): string {
  return `${TEST_BUSINESS_PREFIX} Smoke ${purpose} ${String(Date.now())}`;
}

/**
 * Creates a business through the UI (POST /businesses) and returns the ID from the page it opens
 * (/b/{businessId}). The ID always comes from the app, never from the test.
 */
export async function createBusiness(page: Page, name: string): Promise<string> {
  await page.goto('/businesses/new');
  await page.getByLabel('Business name').fill(name);
  await page.getByRole('button', { name: 'Create business' }).click();
  await page.waitForURL(/\/b\/[0-9a-f-]{36}$/i, { timeout: API_TIMEOUT });
  const businessId = new URL(page.url()).pathname.split('/')[2];
  if (businessId === undefined) throw new Error(`No business ID in ${page.url()}`);
  return businessId;
}

/**
 * Opens the Approvals inbox filtered to pending items and waits until it has loaded. Returns how
 * many pending items it lists; an inbox that fails to load fails the test.
 */
export async function openPendingApprovals(page: Page, businessId: string): Promise<number> {
  await page.goto(`/b/${businessId}/approvals`);
  const inbox = page.getByRole('region', { name: 'Approvals' });
  await expect(inbox).toBeVisible({ timeout: API_TIMEOUT });
  await inbox.getByLabel('Filter by status').selectOption('pending');

  const items = inbox.getByRole('listitem');
  const empty = inbox.getByText('No approvals yet');
  const failed = inbox.getByText(/^Approvals (could not be loaded|are unavailable)$/);
  await expect(items.first().or(empty).or(failed)).toBeVisible({ timeout: API_TIMEOUT });
  await expect(failed).toHaveCount(0);
  return items.count();
}
