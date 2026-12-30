/** Who may change a live budget, and what waits (D39, 30 Dec 2026; docs/api/week-6-contract-answers.md, section 6). */
import { setupServer } from 'msw/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { addMockCampaign, setMockLimit } from '@/test/mock-campaign';
import { getMockApprovals } from './approvals';
import {
  campaignPublishingHandlers,
  mockBudgetNeedsApproval,
  type MockCampaign,
} from './campaign-publishing';
import { resetMockConnections } from './connections';
import { resetMockDb, type MockDb } from './db';

const server = setupServer(...campaignPublishingHandlers);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterAll(() => {
  server.close();
});

const OWNER = 'owner';
const ADMIN = 'priya@example.com';
const EDITOR = 'arjun@example.com';
const api = createCampaignsEndpoints(() => Promise.resolve('mock-token'));
let db: MockDb;
let businessId: string;
let keys = 0;
beforeEach(() => {
  db = resetMockDb();
  resetMockConnections();
  businessId = db.businesses.find(({ name }) => name === 'Sunrise Dental')?.id ?? '';
  setMockLimit(db, businessId, 1_000_000_000);
});

function signInAs(who: string): void {
  if (who === OWNER) return; // Who the mock starts with.
  const user = db.users.find(({ email }) => email === who);
  if (!user) throw new Error(`No seeded user ${who}`);
  db.currentUserId = user.id;
}
const running = (rupees: number) =>
  addMockCampaign(db, businessId, {
    status: 'active',
    done: 6,
    activatedAt: '2026-12-20T05:00:00.000Z',
    budget: { amountMinor: rupees * 100, currency: 'INR' },
  });
/** Sends a new budget: does it go to Facebook at once, or wait for approval? */
async function change(row: MockCampaign, rupees: number): Promise<'sent' | 'waits'> {
  const budget = { amountMinor: rupees * 100, currency: 'INR' };
  const { pendingApproval, change: sent } = await api.setBudget(
    businessId,
    row.id,
    { budget },
    `budget-${String((keys += 1))}`,
  );
  const waiting = getMockApprovals(db).some(({ id }) => id === pendingApproval?.id);
  expect(waiting).toBe(sent?.status !== 'in_progress');
  return waiting ? 'waits' : 'sent';
}
/** Facebook has the new budget. */
async function confirm(row: MockCampaign): Promise<void> {
  row.changeSince = 0;
  await api.getCampaign(businessId, row.id);
}

describe('mock budget changes', () => {
  it.each([OWNER, ADMIN])('go straight through for %s, however large', async (who) => {
    signInAs(who);
    expect(await change(running(500), 50_000)).toBe('sent');
    expect(await change(running(50_000), 1)).toBe('sent');
  });

  it.each([OWNER, ADMIN, EDITOR])('never wait when %s cuts the budget', async (who) => {
    signInAs(who);
    expect(await change(running(50_000), 1)).toBe('sent');
    expect(await change(running(100), 79)).toBe('sent');
  });

  it('are never refused by the monthly limit when they spend less', async () => {
    setMockLimit(db, businessId, 100_000);
    expect(await change(running(5_000), 4_000)).toBe('sent');
  });

  it('of an Editor go through within both 20 % and ₹2,000', async () => {
    signInAs(EDITOR);
    expect(await change(running(10_000), 12_000)).toBe('sent');
    expect(await change(running(100), 120)).toBe('sent');
  });

  it('of an Editor wait above 20 %, also below ₹2,000', async () => {
    signInAs(EDITOR);
    expect(await change(running(100), 121)).toBe('waits');
  });

  it('of an Editor wait above ₹2,000, also below 20 %', async () => {
    signInAs(EDITOR);
    expect(await change(running(50_000), 52_001)).toBe('waits');
  });

  it('of one day add up, and a new day starts again', async () => {
    signInAs(EDITOR);
    const row = running(100);
    expect(await change(row, 110)).toBe('sent');
    await confirm(row);
    expect(await change(row, 120)).toBe('sent');
    await confirm(row);
    expect(row.budget.amountMinor).toBe(12_000);
    if (!row.budgetDayStart) throw new Error('The budget of this morning was not kept');
    // Yesterday's changes do not count today.
    row.budgetDayStart.day = '2026-01-01';
    expect(await change(row, 130)).toBe('sent');
    await confirm(row);
    // From ₹120 this morning, ₹144 is the most.
    expect(await change(row, 145)).toBe('waits');
  });

  it('back up to what it was this morning is no raise', async () => {
    signInAs(EDITOR);
    const row = running(100);
    expect(await change(row, 50)).toBe('sent');
    await confirm(row);
    expect(await change(row, 100)).toBe('sent');
  });
});

describe('the rule for a new budget', () => {
  const money = (rupees: number, currency = 'INR') => ({ amountMinor: rupees * 100, currency });
  const needs = (by: 'decider' | 'editor' | 'ai', now: number, next: number) =>
    mockBudgetNeedsApproval({ by, now: money(now), dayStartMinor: now * 100, next: money(next) });

  it('lets every change of the AI wait on Assist, a cut too', () => {
    expect(needs('ai', 1_000, 1_050)).toBe(true);
    expect(needs('ai', 1_000, 990)).toBe(true);
    expect(needs('editor', 1_000, 990)).toBe(false);
  });

  it('counts only the percentage in another currency', () => {
    const next = { by: 'editor', now: money(50_000, 'USD'), dayStartMinor: 5_000_000 } as const;
    expect(mockBudgetNeedsApproval({ ...next, next: money(60_000, 'USD') })).toBe(false);
    expect(mockBudgetNeedsApproval({ ...next, next: money(60_001, 'USD') })).toBe(true);
  });
});
