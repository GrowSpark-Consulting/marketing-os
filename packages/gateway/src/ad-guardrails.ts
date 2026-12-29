/**
 * The ad spend guardrails (Week 3 plan day 18; V1 plan 9.7; D27). They live in the gateway, not in the
 * wizard: an action that touches ads declares what it does (`ActionSpec.adAction`), and the gateway
 * checks it whoever asks, on the request and again on approve.
 *
 * 1. Monthly limit: what the ad account spent this month (day 20), and what all its campaigns plan to spend
 *    in it or a later month, this one included, stays within the ad account's limit. No limit set → nothing can be published. Refused
 *    (409), never sent to approval: raising the limit is its own, logged decision.
 * 2. Daily change: a live budget changed by more than the business's amount or percentage since the ad account's
 *    day began needs approval (`changesTooMuch`).
 * 3. The AI: in Manual always, in Assist unless the business turned the rule off, a change to an ad
 *    needs approval. In Autopilot only within the Autopilot limits and rule 2.
 *
 * 4. A pause (day 20, D30) spends nothing and stops spending: it runs at once for a member and for the
 *    system, also when the monthly limit is used up. Only a pause the AI asks for needs approval, always.
 *
 * The values are business settings (settings.ts); a missing or unreadable one means the strict rule.
 */
import type { AdSpendConflictDetails, Money } from '@marketing-os/contracts';
import { moneySchema } from '@marketing-os/contracts';
import { ConflictError, getContext } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { z } from 'zod';
import {
  LIMIT_NOT_SET_TEXT,
  limitUsedText,
  monthlyExcess,
  mostSpentInAMonth,
  overLimitText,
  spendsThisMonth,
  type PlannedBudget,
} from './ad-spend.js';
import { readMonthSpend, spentMinor } from './meta/ad-metrics.js';
import { submittedBudgets } from './meta/draft-store.js';
import { refusal } from './refusal.js';
import {
  AD_ASSIST_APPROVAL_SETTING,
  AD_BUDGET_CHANGE_SETTING,
  DEFAULT_MONTHLY_LIMIT_ALERTS,
  MONTHLY_LIMIT_ALERTS_SETTING,
  monthlyLimitAlertsSchema,
  monthlySpendLimitSetting,
  readApprovalLimits,
  readSetting,
} from './settings.js';

/** What an action does to ads, for the guardrails. */
export interface AdAction {
  /** Meta's ID of the ad account. */
  adAccountExternalId: string;
  /** The ad account's currency. */
  currency: string;
  /**
   * What the campaign may spend once the action is done; null when the action spends nothing new (a
   * pause, a new text).
   */
  budget: PlannedBudget | null;
  /** The draft the campaign comes from, so it is not counted twice. */
  campaignDraftId: string | null;
  /** For a change to a live budget. */
  budgetChange?: {
    /** The budget now. Spending less is never refused by the monthly limit. */
    currentMinor: number;
    /** The budget when the ad account's day began, so several small changes in one day add up. */
    dayStartMinor: number;
  };
  /** It only pauses something that runs (rule 4). */
  pausesLive?: true;
}

/** D27's defaults, for a missing or unreadable setting. */
export const DEFAULT_BUDGET_CHANGE_PERCENT = 20;

const storedLimitSchema = z.object({
  amountMinor: moneySchema.shape.amountMinor.positive(),
  currency: moneySchema.shape.currency,
  setAt: z.iso.datetime({ offset: false }).nullable().default(null),
  setByUserId: z.uuid().nullable().default(null),
});
export type StoredSpendLimit = z.infer<typeof storedLimitSchema>;

/** The ad account's monthly limit; null: not set. */
export async function readMonthlyLimit(
  adAccountExternalId: string,
  db?: Pick<TenantTransaction, 'businessSetting'>,
): Promise<StoredSpendLimit | null> {
  const key = monthlySpendLimitSetting(adAccountExternalId);
  return (await readSetting(key, storedLimitSchema, db)) ?? null;
}

export const readMonthlyLimitAlerts = async (db?: Pick<TenantTransaction, 'businessSetting'>) =>
  (await readSetting(MONTHLY_LIMIT_ALERTS_SETTING, monthlyLimitAlertsSchema, db)) ??
  DEFAULT_MONTHLY_LIMIT_ALERTS;

function overLimit(message: string, details: AdSpendConflictDetails) {
  return refusal('spend_guardrail', new ConflictError(message, { details }));
}

/** Rule 1. Throws a refusal (409 with adSpendConflictDetailsSchema). */
export async function assertWithinMonthlyLimit(
  ad: AdAction,
  now: Date,
  db: Pick<TenantTransaction, 'businessSetting' | 'campaignDraft' | 'adMetricsDaily'> = getContext()
    .db,
): Promise<void> {
  if (ad.budget === null) return;
  const { adAccountExternalId, currency, budget, budgetChange } = ad;
  if (budgetChange !== undefined && budget.amountMinor <= budgetChange.currentMinor) return;
  const stored = await readMonthlyLimit(adAccountExternalId, db);
  // A limit in another currency cannot be compared (nothing is converted): as good as none.
  if (stored?.currency !== currency) {
    throw overLimit(LIMIT_NOT_SET_TEXT, {
      reason: 'monthly_spend_limit_not_set',
      adAccountExternalId,
      month: null,
      limit: null,
      planned: null,
      over: null,
    });
  }
  const others = await submittedBudgets(db, adAccountExternalId, ad.campaignDraftId);
  const actual = await readMonthSpend(db, adAccountExternalId, budget.timezone, now);
  const excess = monthlyExcess(budget, others, stored.amountMinor, now, actual);
  const money = (amountMinor: number): Money => ({ amountMinor, currency });
  const spent = spentMinor(actual);
  const { pausePercent } = await readMonthlyLimitAlerts(db);
  // Used up as far as the watch on the limit goes (monthly-limit.ts): it would pause this again at once.
  if (
    actual !== null &&
    spent * 100 >= pausePercent * stored.amountMinor &&
    spendsThisMonth(budget, now)
  ) {
    throw overLimit(limitUsedText(money(spent), money(stored.amountMinor)), {
      reason: 'monthly_spend_limit_exceeded',
      adAccountExternalId,
      month: actual.day.slice(0, 7),
      limit: money(stored.amountMinor),
      planned: money(Math.max(spent, excess?.plannedMinor ?? 0)),
      over: money(Math.max(0, spent - stored.amountMinor, excess?.overMinor ?? 0)),
    });
  }
  if (excess === null) return;
  throw overLimit(overLimitText(excess, money(stored.amountMinor)), {
    reason: 'monthly_spend_limit_exceeded',
    adAccountExternalId,
    month: excess.month,
    limit: money(stored.amountMinor),
    planned: money(excess.plannedMinor),
    over: money(excess.overMinor),
  });
}

/**
 * Rule 1 again in the transaction that queues the job. The update changes nothing: it locks the
 * limit's row until the transaction ends, so two campaigns published at the same moment are counted one
 * after the other and cannot both take the last of the money.
 */
export async function holdMonthlyLimit(
  tx: TenantTransaction,
  ad: AdAction,
  now: Date,
): Promise<void> {
  if (ad.budget === null) return;
  const key = monthlySpendLimitSetting(ad.adAccountExternalId);
  await tx.businessSetting.updateMany({ where: { key }, data: { key } });
  await assertWithinMonthlyLimit(ad, now, tx);
}

/** For the business's Autopilot limit on spend: the most the action may spend in any one month. */
export const adSpendOf = (ad: AdAction | undefined): { spend?: Money } =>
  ad === undefined || ad.budget === null
    ? {}
    : { spend: { amountMinor: mostSpentInAMonth(ad.budget), currency: ad.currency } };

/** D27: in Assist the AI asks before every change to a running ad, unless the business turned that off. */
export const assistMayChangeAds = async () =>
  (await readSetting(AD_ASSIST_APPROVAL_SETTING, z.boolean())) === false;

/**
 * Rule 2: changed too much since the day began. Two measures: the business's amount per day (week 6, D39; default ₹2,000)
 * and the percentage. A person may raise a budget up to the amount, whatever the percentage, and not beyond it; a cut
 * needs approval only when it is past both. For the AI both count. Without an amount (switched off, or the ad account
 * has another currency) only the percentage counts.
 */
async function changesTooMuch(ad: AdAction): Promise<boolean> {
  if (ad.budgetChange === undefined || ad.budget === null) return false;
  const percent =
    (await readSetting(AD_BUDGET_CHANGE_SETTING, z.number().min(0).max(100))) ??
    DEFAULT_BUDGET_CHANGE_PERCENT;
  const { dayStartMinor } = ad.budgetChange;
  const change = ad.budget.amountMinor - dayStartMinor;
  const pastPercent = Math.abs(change) * 100 > percent * dayStartMinor;
  const { budgetChangePerDay: amount } = await readApprovalLimits();
  if (amount?.currency !== ad.currency) return pastPercent;
  const pastAmount = Math.abs(change) > amount.amountMinor;
  if (getContext().actorType === 'ai') return pastAmount || pastPercent;
  return change > 0 ? pastAmount : pastAmount && pastPercent;
}

/**
 * Rules 2 and 3: true when the action needs approval whatever the action itself says.
 * `withinAutopilotLimits`: the business's Autopilot limits allow it (policy.ts).
 */
export async function adActionNeedsApproval(
  ad: AdAction,
  withinAutopilotLimits: () => Promise<boolean>,
): Promise<boolean> {
  const ctx = getContext();
  if (ad.pausesLive === true) return ctx.actorType === 'ai';
  if (ctx.actorType === 'system') return true;
  if (ctx.actorType === 'ai') {
    const business = await ctx.db.business.findFirst({ select: { autonomyLevel: true } });
    switch (business?.autonomyLevel) {
      case 'autopilot':
        if (!(await withinAutopilotLimits())) return true;
        break;
      case 'assist':
        if (!(await assistMayChangeAds())) return true;
        break;
      default:
        return true;
    }
  }
  return changesTooMuch(ad);
}
