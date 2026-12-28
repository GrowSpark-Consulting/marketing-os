/** What an ad account spent this month, next to its limit (Week 3 day 20). */
import { cleanup, screen } from '@testing-library/react';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { getMockMetaAssets, resetMockConnections } from '@/mocks/connections';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { setMockSpendLimit, spendLimitHandlers } from '@/mocks/spend-limits';
import { businessOf, renderInBusiness } from '@/test/mock-business';
import { addMockCampaign } from '@/test/mock-campaign';
import { SpendLimitCard } from './spend-limit-card';

const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
}));
const server = setupServer(...spendLimitHandlers);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterEach(cleanup);
afterAll(() => {
  server.close();
});

const SUNRISE = 'Sunrise Dental';
let db: MockDb;
let businessId: string;
beforeEach(() => {
  db = resetMockDb();
  resetMockConnections();
  businessId = businessOf(db, SUNRISE).id;
});
function open(spentMinor: number | null, limitMinor: number | null) {
  const account = getMockMetaAssets(businessId).assets.find(({ kind }) => kind === 'ad_account');
  if (account?.kind !== 'ad_account') throw new Error('No ad account');
  const { id, externalId, name, currency } = account;
  if (limitMinor !== null) {
    setMockSpendLimit(db, businessId, externalId, { amountMinor: limitMinor, currency });
  }
  addMockCampaign(db, businessId, {
    adAccount: { externalId, name, currency, timezone: 'Asia/Kolkata' },
    ...(spentMinor !== null && {
      resultDays: [{ day: new Date().toISOString().slice(0, 10), spentMinor, leads: 0 }],
      syncedAt: new Date().toISOString(),
    }),
  });
  renderInBusiness(db, SUNRISE, <SpendLimitCard businessId={businessId} adAccountId={id} />);
}

it('shows the part of the limit that is spent', async () => {
  open(850_000, 1_000_000);
  const meter = await screen.findByRole('meter');
  expect(meter.getAttribute('aria-valuenow')).toBe('85');
  expect(screen.getByText('₹8,500.00')).toBeTruthy();
  expect(screen.getByText(/^Updated/)).toBeTruthy();
});

it('never draws more than a full bar', async () => {
  open(1_200_000, 1_000_000);
  const meter = await screen.findByRole('meter');
  expect(meter.getAttribute('aria-valuenow')).toBe('100');
  expect(meter.getAttribute('aria-valuetext')).toMatch(/^120/);
});

it('shows only the amount without a limit, and nothing before the first numbers', async () => {
  open(850_000, null);
  expect(await screen.findByText('₹8,500.00')).toBeTruthy();
  expect(screen.queryByRole('meter')).toBeNull();
  cleanup();
  db = resetMockDb();
  businessId = businessOf(db, SUNRISE).id;
  open(null, 1_000_000);
  expect(await screen.findByDisplayValue('10000.00')).toBeTruthy();
  expect(screen.queryByText(/Spent this month/)).toBeNull();
});
