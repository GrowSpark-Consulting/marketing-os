/**
 * The monthly limit while campaigns run (day 20, D30; Raja to confirm the numbers): what an ad account
 * really spent this month, from Meta's numbers and in the ad account's own month, against its limit.
 *
 * - At 80 % and at 90 % Owners are told, once each per month and limit.
 * - At 100 % the system pauses every running campaign of that ad account, through the gateway, and tells the
 *   Owners. Nothing is switched on again by itself: someone raises the limit, or waits for the new month,
 *   and resumes.
 *
 * Meta's numbers come up to an hour late, so an ad account can pass its limit by what it spends in that
 * time. The spending limit in Meta itself is the backstop (the checklist and the list ask for it).
 */
import type { Money } from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { readMonthlyLimit, readMonthlyLimitAlerts } from '../ad-guardrails.js';
import { moneyText } from '../ad-spend.js';
import type { Gateway } from '../gateway.js';
import { notifyRoles } from '../notifications.js';
import { readMonthSpend, spentMinor, type AdAccountRef } from './ad-metrics.js';
import { CAMPAIGN_INCLUDE, CAMPAIGN_PAUSE_ALL_ACTION, changing, mayRun } from './campaign-store.js';

export interface LimitUse {
  /** `2027-01` */
  month: string;
  limit: Money;
  spent: Money;
  syncedAt: Date;
  /** Rounded down. */
  percent: number;
  /** The highest level passed that Owners are told about; null: below all. */
  near: number | null;
  reached: boolean;
}

/** Null: no limit in this currency, or no numbers of this month yet. */
export async function limitUse(
  { adAccountExternalId, currency, timezone }: AdAccountRef,
  now: Date,
  db: Pick<TenantTransaction, 'adMetricsDaily' | 'businessSetting'> = getContext().db,
): Promise<LimitUse | null> {
  const [limit, actual, alerts] = await Promise.all([
    readMonthlyLimit(adAccountExternalId, db),
    readMonthSpend(db, adAccountExternalId, timezone, now),
    readMonthlyLimitAlerts(db),
  ]);
  if (limit?.currency !== currency || actual === null) return null;
  const spent = spentMinor(actual);
  const passed = (percent: number) => spent * 100 >= percent * limit.amountMinor;
  const levels = alerts.notifyPercents.filter(passed);
  return {
    month: actual.day.slice(0, 7),
    limit: { amountMinor: limit.amountMinor, currency },
    spent: { amountMinor: spent, currency },
    syncedAt: actual.syncedAt,
    percent: Math.floor((spent * 100) / limit.amountMinor),
    near: levels.length === 0 ? null : Math.max(...levels),
    reached: passed(alerts.pausePercent),
  };
}

/** After every sync, as the system. Asking again changes nothing and tells nobody twice. */
export async function enforceMonthlyLimit(
  account: AdAccountRef & { name: string },
  gateway: Pick<Gateway, 'execute'>,
  now: Date,
): Promise<'fine' | 'near' | 'reached'> {
  const use = await limitUse(account, now);
  if (use === null || (use.near === null && !use.reached)) return 'fine';
  const { db } = getContext();
  const id = account.adAccountExternalId;
  const key = (level: string) =>
    `${level}:${id}:${use.month}:${String(use.limit.amountMinor)}${use.limit.currency}`;
  const amounts = `${moneyText(use.spent)} of its ${moneyText(use.limit)} monthly limit`;
  if (!use.reached) {
    await notifyRoles(['owner'], {
      type: 'ads.monthly_limit_near',
      title: `${String(use.near)} % of the monthly ad limit is spent`,
      body: `${account.name} has spent ${amounts}. When the limit is reached, its campaigns are paused. You can raise the limit.`,
      path: '/ads/campaigns',
      entity: null,
      dedupeKey: key(`ads.monthly_limit_near:${String(use.near)}`),
    });
    return 'near';
  }
  const rows = await db.campaign.findMany({
    where: {
      adAccountExternalId: id,
      OR: [{ status: 'active' }, { metaState: 'active' }, { changeStatus: 'in_progress' }],
    },
    include: CAMPAIGN_INCLUDE,
  });
  // Not again while a pause is under way; one that failed is tried again with the next sync.
  if (rows.some((row) => mayRun(row) && !(row.changeKind === 'pause' && changing(row, now)))) {
    await gateway.execute({
      type: CAMPAIGN_PAUSE_ALL_ACTION,
      input: { adAccountExternalId: id },
      reason: `Monthly spend limit reached: ${account.name} has spent ${amounts}.`,
    });
  }
  await notifyRoles(['owner'], {
    type: 'ads.monthly_limit_reached',
    title: 'Monthly ad limit reached: campaigns paused',
    body: `${account.name} has spent ${amounts}. Its campaigns are paused. To go on, raise the limit or wait for next month, then resume them.`,
    path: '/ads/campaigns',
    entity: null,
    dedupeKey: key('ads.monthly_limit_reached'),
  });
  return 'reached';
}
