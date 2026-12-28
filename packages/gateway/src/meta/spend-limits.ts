/**
 * The monthly spend limit of an ad account (Week 3 plan day 18; V1 plan 9.7; D27): read it with a value
 * to start from, and set it. Contract: packages/contracts/src/shared/ad-spend.ts. The gateway enforces
 * it (ad-guardrails.ts); the API route checks the role.
 */
import {
  AD_BUDGET_OPTIONS,
  type AdSpendLimit,
  type Money,
  type UpdateAdSpendLimitRequest,
} from '@marketing-os/contracts';
import {
  ForbiddenError,
  getContext,
  NotFoundError,
  readStoredBrainFields,
  recordActivity,
  ValidationError,
} from '@marketing-os/core';
import type { ConnectedAsset } from '@marketing-os/db';
import { readMonthlyLimit, type StoredSpendLimit } from '../ad-guardrails.js';
import { userNames } from '../approvals.js';
import { monthlySpendLimitSetting } from '../settings.js';
import { readMonthSpend, spentMinor } from './ad-metrics.js';
import { adAccountDetailsSchema } from './views.js';

/**
 * The onboarding answer → a limit to suggest: the top of the range the client named, so their own plan
 * fits in it. "Over ₹1,00,000" names no top: the suggestion stays at ₹1,00,000 and the owner raises it.
 * No budget named → nothing. The ranges are in INR, so they only fit an INR ad account.
 */
const SUGGESTED_INR_MINOR: Readonly<
  Record<(typeof AD_BUDGET_OPTIONS)[number]['value'], number | null>
> = {
  none_yet: null,
  under_10k: 1_000_000,
  '10k_25k': 2_500_000,
  '25k_50k': 5_000_000,
  '50k_1l': 10_000_000,
  over_1l: 10_000_000,
  not_sure: null,
};

async function suggestionFor(currency: string): Promise<AdSpendLimit['suggestion']> {
  if (currency !== 'INR') return null;
  const brain = await getContext().db.businessBrain.findFirst({ select: { fields: true } });
  const answer = readStoredBrainFields(brain?.fields)['goals.monthlyAdBudget']?.value;
  const option = AD_BUDGET_OPTIONS.find((o) => o.value === answer);
  const amountMinor = option === undefined ? null : SUGGESTED_INR_MINOR[option.value];
  return option === undefined || amountMinor === null
    ? null
    : {
        limit: { amountMinor, currency },
        source: 'onboarding_monthly_ad_budget',
        basedOn: option.label,
      };
}

type AdAccount = ConnectedAsset & { currency: string };

async function adAccountOf(assetId: string): Promise<AdAccount> {
  const row = await getContext().db.connectedAsset.findFirst({
    where: { id: assetId, kind: 'ad_account' },
  });
  const currency = row?.currency ?? null;
  if (row === null || currency === null) throw new NotFoundError();
  return { ...row, currency };
}

const moneyOf = (stored: StoredSpendLimit | null): Money | null =>
  stored === null ? null : { amountMinor: stored.amountMinor, currency: stored.currency };

async function toView(account: AdAccount, now: Date): Promise<AdSpendLimit> {
  const stored = await readMonthlyLimit(account.externalId);
  // A limit in another currency cannot be used (nothing is converted): it has to be set again.
  const limit = stored?.currency === account.currency ? stored : null;
  const userId = limit?.setByUserId ?? null;
  const [spend, suggestion, names] = await Promise.all([
    readMonthSpend(
      getContext().db,
      account.externalId,
      adAccountDetailsSchema.parse(account.details).timezone ?? 'UTC',
      now,
    ),
    suggestionFor(account.currency),
    userNames(userId === null ? [] : [userId]),
  ]);
  return {
    adAccount: {
      id: account.id,
      externalId: account.externalId,
      name: account.name,
      currency: account.currency,
    },
    limit: moneyOf(limit),
    setAt: limit?.setAt ?? null,
    setBy: userId === null ? null : { type: 'user', userId, name: names.get(userId) ?? null },
    suggestion,
    spentThisMonth:
      spend === null
        ? null
        : {
            month: spend.day.slice(0, 7),
            spent: { amountMinor: spentMinor(spend), currency: account.currency },
            percent:
              limit === null ? null : Math.floor((spentMinor(spend) * 100) / limit.amountMinor),
            syncedAt: spend.syncedAt.toISOString(),
          },
  };
}

export async function getAdSpendLimit(assetId: string, now: Date): Promise<AdSpendLimit> {
  return toView(await adAccountOf(assetId), now);
}

/** Owner or Admin (route registry). Never the AI or a job: they would be raising their own limit. */
export async function setAdSpendLimit(
  assetId: string,
  { limit }: UpdateAdSpendLimitRequest,
  now: Date,
): Promise<AdSpendLimit> {
  const ctx = getContext();
  const account = await adAccountOf(assetId);
  if (ctx.actorType !== 'user' || ctx.userId === undefined) {
    throw new ForbiddenError('Only an Owner or an Admin sets the spend limit.', {
      details: { reason: 'role_not_allowed' },
    });
  }
  const refuse = (path: string, code: string, message: string) =>
    new ValidationError('The spend limit is invalid.', {
      details: { issues: [{ path, code, message }] },
    });
  if (limit.currency !== account.currency) {
    throw refuse(
      'limit.currency',
      'other_currency',
      `Give the limit in ${account.currency}, the currency of this ad account.`,
    );
  }
  if (limit.amountMinor === 0) {
    throw refuse('limit.amountMinor', 'must_be_above_zero', 'Set a limit above zero.');
  }
  const key = monthlySpendLimitSetting(account.externalId);
  const value: StoredSpendLimit = {
    ...limit,
    setAt: now.toISOString(),
    setByUserId: ctx.userId,
  };
  const businessId = ctx.requireBusinessId();
  await ctx.db.$transaction(async (tx) => {
    const from = moneyOf(await readMonthlyLimit(account.externalId, tx));
    await tx.businessSetting.upsert({
      where: { businessId_key: { businessId, key } },
      create: { businessId, key, value },
      update: { value },
    });
    await recordActivity(
      'ads.spend_limit_changed',
      { type: 'connected_asset', id: account.id },
      null,
      { adAccountExternalId: account.externalId, limit, from },
      tx,
    );
  });
  return toView(account, now);
}
