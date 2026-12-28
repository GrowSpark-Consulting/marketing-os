/** A submitted campaign in the mock API, in any status, for page tests. */
import { actorFor } from '@/mocks/brain-state';
import { getMockCampaigns, type MockCampaign } from '@/mocks/campaign-publishing';
import { uuidv7, type MockDb } from '@/mocks/db';
import { setMockSpendLimit } from '@/mocks/spend-limits';

export function addMockCampaign(
  db: MockDb,
  businessId: string,
  part: Partial<MockCampaign> = {},
): MockCampaign {
  const now = new Date().toISOString();
  const row: MockCampaign = {
    id: uuidv7(),
    businessId,
    draftId: uuidv7(),
    name: 'Implants in Chennai',
    status: 'publishing_off',
    goal: 'leads',
    adAccount: {
      externalId: '1234567890',
      name: 'Sunrise Dental ads',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
    },
    budget: { amountMinor: 50_000, currency: 'INR' },
    budgetType: 'daily',
    budgetLevel: 'campaign',
    startsAt: null,
    endsAt: null,
    delivery: null,
    problem: null,
    destinationUrl: null,
    requestedBy: actorFor(db, db.currentUserId),
    reason: null,
    approvalId: null,
    approvedBy: null,
    approvedAt: now,
    selfApproved: true,
    scheduledTaskId: null,
    activatedAt: null,
    done: 0,
    working: null,
    createdAt: now,
    updatedAt: now,
    ...part,
  };
  getMockCampaigns(db).push(row);
  return row;
}

/** The monthly limit of the ad account that `addMockCampaign` uses, in paise. */
export const setMockLimit = (db: MockDb, businessId: string, amountMinor: number): void => {
  setMockSpendLimit(db, businessId, '1234567890', { amountMinor, currency: 'INR' });
};
