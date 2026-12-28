/**
 * MSW handlers for the monthly spend limit of an ad account (contracts shared/ad-spend.ts; D27), part
 * of the `connections` group. The limit belongs to the ad account, not to the connection, so it stays
 * when Facebook is disconnected.
 */
import {
  AD_BUDGET_OPTIONS,
  adSpendLimitSchema,
  updateAdSpendLimitRequestSchema,
  type AdSpendLimit,
  type ConnectedAsset,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, requireBusiness, requirePermission } from './accounts';
import { actorFor, getMockBrain } from './brain-state';
import { spentThisMonth } from './campaign-results';
import { getMockMetaAssets } from './connections';
import { getMockDb, saveMockDb, type MockDb } from './db';
import { MockApiError, handle, notFound, ok, parseInput, readBody } from './respond';

const ROUTE = `${API_BASE_URL}/api/v1/businesses/:businessId/connections/meta/ad-accounts/:adAccountId/spend-limit`;

type Stored = Pick<AdSpendLimit, 'limit' | 'setAt' | 'setBy'>;
type MockDbWithLimits = MockDb & { spendLimits?: Record<string, Stored> };
type AdAccount = Extract<ConnectedAsset, { kind: 'ad_account' }>;

/** The onboarding answer → the top of its range, in paise. */
const SUGGESTED: Readonly<Record<string, number>> = {
  under_10k: 1_000_000,
  '10k_25k': 2_500_000,
  '25k_50k': 5_000_000,
  '50k_1l': 10_000_000,
  over_1l: 10_000_000,
};

const limitsOf = (db: MockDb) => ((db as MockDbWithLimits).spendLimits ??= {});

export function getMockSpendLimit(db: MockDb, businessId: string, externalId: string) {
  return limitsOf(db)[`${businessId}:${externalId}`]?.limit ?? null;
}

/** For tests of what the limit does; people set it through the API. */
export function setMockSpendLimit(
  db: MockDb,
  businessId: string,
  externalId: string,
  limit: NonNullable<Stored['limit']>,
): void {
  limitsOf(db)[`${businessId}:${externalId}`] = {
    limit,
    setAt: new Date().toISOString(),
    setBy: null,
  };
}

function toView(db: MockDb, businessId: string, account: AdAccount): AdSpendLimit {
  const { id, externalId, name, currency } = account;
  const stored = limitsOf(db)[`${businessId}:${externalId}`];
  const answer = getMockBrain(db, businessId).fields['goals.monthlyAdBudget']?.value;
  const option = AD_BUDGET_OPTIONS.find(({ value }) => value === answer);
  const amountMinor = option === undefined ? undefined : SUGGESTED[option.value];
  return {
    adAccount: { id, externalId, name, currency },
    limit: stored?.limit ?? null,
    setAt: stored?.setAt ?? null,
    setBy: stored?.setBy ?? null,
    spentThisMonth: spentThisMonth(db, businessId, account, stored?.limit ?? null),
    suggestion:
      option === undefined || amountMinor === undefined || currency !== 'INR'
        ? null
        : {
            limit: { amountMinor, currency },
            source: 'onboarding_monthly_ad_budget',
            basedOn: option.label,
          },
  };
}

type Params = { businessId: string; adAccountId: string };
const refuse = (path: string, code: string, message: string) =>
  new MockApiError(400, 'VALIDATION_ERROR', 'The spend limit is invalid.', {
    issues: [{ path, code, message }],
  });

function route(write: boolean) {
  return ({ request, params }: { request: Request; params: Params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      if (write) requirePermission(role, 'business.settings');
      const account = getMockMetaAssets(business.id).assets.find(
        ({ id }) => id === params.adAccountId,
      );
      if (account?.kind !== 'ad_account') throw notFound();
      if (write) {
        const { limit } = parseInput(updateAdSpendLimitRequestSchema, await readBody(request));
        if (limit.currency !== account.currency) {
          throw refuse('limit.currency', 'other_currency', 'Another currency.');
        }
        if (limit.amountMinor === 0) {
          throw refuse('limit.amountMinor', 'must_be_above_zero', 'Set a limit above zero.');
        }
        limitsOf(db)[`${business.id}:${account.externalId}`] = {
          limit,
          setAt: new Date().toISOString(),
          setBy: actorFor(db, auth.userId),
        };
        saveMockDb();
      }
      return ok(adSpendLimitSchema, toView(db, business.id, account));
    });
}

export const spendLimitHandlers = [
  http.get<Params>(ROUTE, route(false)),
  http.put<Params>(ROUTE, route(true)),
];
