/**
 * The numbers of the mock campaigns, a day at a time, and what an ad account spent this month against its
 * limit (D30; packages/gateway/src/meta/monthly-limit.ts). Days are UTC days here, close enough for a mock.
 */
import type { AdSpendLimit, CampaignResults, Money } from '@marketing-os/contracts';
import type { MockCampaign } from './campaign-publishing';
import type { MockDb } from './db';

/** What Facebook reported for one day. */
export type MockResultDay = {
  day: string;
  spentMinor: number;
  leads: number;
  /** For the Meta dashboard only. */
  impressions?: number;
  reach?: number;
  clicks?: number;
};
type Days = { from?: string | undefined; to?: string | undefined };

const campaignsOf = (db: MockDb) => (db as MockDb & { campaigns?: MockCampaign[] }).campaigns ?? [];

const sum = (days: readonly MockResultDay[], part: 'spentMinor' | 'leads') =>
  days.reduce((total, day) => total + day[part], 0);

export function resultsOf(row: MockCampaign, { from, to }: Days = {}): CampaignResults {
  const days = (row.resultDays ?? []).filter(
    ({ day }) => (from === undefined || day >= from) && (to === undefined || day <= to),
  );
  const { currency } = row.budget;
  const spent = sum(days, 'spentMinor');
  const leads = sum(days, 'leads');
  return {
    spent: { amountMinor: spent, currency },
    leads,
    costPerLead: leads === 0 ? null : { amountMinor: Math.round(spent / leads), currency },
    syncedAt: row.syncedAt ?? null,
  };
}

/** Null until the numbers of the ad account were read once. */
export function spentThisMonth(
  db: MockDb,
  businessId: string,
  account: { externalId: string; currency: string },
  limit: Money | null,
): NonNullable<AdSpendLimit['spentThisMonth']> | null {
  const month = new Date().toISOString().slice(0, 7);
  const rows = campaignsOf(db).filter(
    (row) => row.businessId === businessId && row.adAccount.externalId === account.externalId,
  );
  const syncedAt = rows.flatMap((row) => row.syncedAt ?? []).sort();
  const last = syncedAt.at(-1);
  if (last === undefined) return null;
  const amountMinor = rows.reduce(
    (total, { resultDays = [] }) =>
      total +
      sum(
        resultDays.filter(({ day }) => day.startsWith(month)),
        'spentMinor',
      ),
    0,
  );
  return {
    month,
    spent: { amountMinor, currency: account.currency },
    percent: limit === null ? null : Math.floor((amountMinor * 100) / limit.amountMinor),
    syncedAt: last,
  };
}
