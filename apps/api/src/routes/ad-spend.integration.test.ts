/**
 * The monthly spend limit routes (Week 3 plan day 18; D27): success, invalid input, wrong role and
 * another business's ad account. That the gateway enforces the limit is tested in packages/gateway
 * ad-guardrails.integration.test.ts.
 */
import { adSpendLimitSchema, type ActivityList, type AdSpendLimit } from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
afterAll(() => h.close());

const inr = (amountMinor: number) => ({ amountMinor, currency: 'INR' });
const owner = h.user('limit-owner');
const admin = h.user('limit-admin');
const editor = h.user('limit-editor');
const viewer = h.user('limit-viewer');
const stranger = h.user('limit-stranger');
let businessId: string;
let foreignId: string;
let inrAccount: string;
let usdAccount: string;
let foreignAccount: string;
let page: string;

const db = (id: string) => h.database.forBusiness(id);

async function connect(id: string) {
  const connection = await db(id).connectedAccount.create({
    data: { businessId: id, provider: 'meta', status: 'active' },
  });
  return async (kind: 'ad_account' | 'page', externalId: string, currency: string | null) =>
    (
      await db(id).connectedAsset.create({
        data: {
          businessId: id,
          connectedAccountId: connection.id,
          kind,
          externalId,
          name: `Asset ${externalId}`,
          currency,
          selected: true,
          checkedAt: new Date(),
        },
      })
    ).id;
}

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Limit Co')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  foreignId = (await h.createBusiness(stranger, 'Other Co')).id;
  const add = await connect(businessId);
  inrAccount = await add('ad_account', '5550001', 'INR');
  usdAccount = await add('ad_account', '5550002', 'USD');
  page = await add('page', '5550003', null);
  foreignAccount = await (await connect(foreignId))('ad_account', '5550004', 'INR');
}, 60_000);

const url = (assetId: string, id = businessId) =>
  `/api/v1/businesses/${id}/connections/meta/ad-accounts/${assetId}/spend-limit`;
const get = (assetId: string, as: TestUser = viewer) =>
  request(h.app).get(url(assetId)).set('Authorization', `Bearer ${as.token}`);
const put = (assetId: string, body: object, as: TestUser = owner) =>
  request(h.app).put(url(assetId)).set('Authorization', `Bearer ${as.token}`).send(body);
const read = async (assetId: string): Promise<AdSpendLimit> => {
  const res = await get(assetId);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return adSpendLimitSchema.parse(res.body);
};
const issueCodes = (res: { body: unknown }) =>
  (
    res.body as { error: { details: { issues: { path: string; code: string }[] } } }
  ).error.details.issues.map((i) => `${i.path}:${i.code}`);
const answerBudget = (answer: string) =>
  request(h.app)
    .patch(`/api/v1/businesses/${businessId}/brain`)
    .set('Authorization', `Bearer ${owner.token}`)
    .send({ fields: { 'goals.monthlyAdBudget': answer } });

describe('the monthly spend limit', () => {
  it('starts empty, with no suggestion before the onboarding question is answered', async () => {
    expect(await read(inrAccount)).toEqual({
      adAccount: {
        id: inrAccount,
        externalId: '5550001',
        name: 'Asset 5550001',
        currency: 'INR',
      },
      limit: null,
      setAt: null,
      setBy: null,
      suggestion: null,
      spentThisMonth: null,
    });
  });

  it('suggests the top of the answered range, only for an ad account in rupees', async () => {
    const cases = [
      ['under_10k', 1_000_000, 'Under ₹10,000'],
      ['25k_50k', 5_000_000, '₹25,000 – ₹50,000'],
      ['over_1l', 10_000_000, 'Over ₹1,00,000'],
    ] as const;
    for (const [answer, amountMinor, basedOn] of cases) {
      const saved = await answerBudget(answer);
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(await read(inrAccount)).toMatchObject({
        // Only suggested: nothing is set until somebody confirms it.
        limit: null,
        suggestion: {
          limit: inr(amountMinor),
          source: 'onboarding_monthly_ad_budget',
          basedOn,
        },
      });
    }
    expect((await read(usdAccount)).suggestion).toBeNull();
    await answerBudget('not_sure');
    expect((await read(inrAccount)).suggestion).toBeNull();
  });

  it('is set by the Owner and Admins, per ad account, in its currency, and logged', async () => {
    const first = await put(inrAccount, { limit: inr(5_000_000) });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(adSpendLimitSchema.parse(first.body)).toMatchObject({
      limit: inr(5_000_000),
      setAt: h.clock.now.toISOString(),
      setBy: { type: 'user', name: owner.name },
    });
    const second = await put(inrAccount, { limit: inr(6_000_000) }, admin);
    expect(second.body).toMatchObject({ limit: inr(6_000_000), setBy: { name: admin.name } });
    const dollars = { amountMinor: 70_000, currency: 'USD' };
    expect((await put(usdAccount, { limit: dollars })).body).toMatchObject({ limit: dollars });
    expect((await read(inrAccount)).limit).toEqual(inr(6_000_000));

    const log = await request(h.app)
      .get(`/api/v1/businesses/${businessId}/activity?action=ads.spend_limit_changed`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect((log.body as ActivityList).data.map((e) => e.metadata)).toEqual([
      { adAccountExternalId: '5550002', limit: dollars, from: null },
      { adAccountExternalId: '5550001', limit: inr(6_000_000), from: inr(5_000_000) },
      { adAccountExternalId: '5550001', limit: inr(5_000_000), from: null },
    ]);
  });

  it('refuses another currency, zero, a fraction, a negative amount and an empty body', async () => {
    const wrong = await put(inrAccount, { limit: { amountMinor: 100, currency: 'USD' } });
    expectError(wrong, 400, 'VALIDATION_ERROR');
    expect(issueCodes(wrong)).toEqual(['limit.currency:other_currency']);
    const zero = await put(inrAccount, { limit: inr(0) });
    expectError(zero, 400, 'VALIDATION_ERROR');
    expect(issueCodes(zero)).toEqual(['limit.amountMinor:must_be_above_zero']);
    for (const body of [{}, { limit: null }, { limit: inr(1.5) }, { limit: inr(-1) }]) {
      expectError(await put(inrAccount, body), 400, 'VALIDATION_ERROR');
    }
    expect((await read(inrAccount)).limit).toEqual(inr(6_000_000));
  });

  it('Editors and Viewers see it but cannot set it', async () => {
    for (const member of [editor, viewer]) {
      expect((await get(inrAccount, member)).status).toBe(200);
      expectError(await put(inrAccount, { limit: inr(1) }, member), 403, 'FORBIDDEN');
    }
  });

  it('another business’s ad account, a Page and an unknown ID are 404', async () => {
    for (const id of [foreignAccount, page, 'not-an-id']) {
      expectError(await get(id, owner), 404, 'NOT_FOUND');
      expectError(await put(id, { limit: inr(100) }), 404, 'NOT_FOUND');
      // Before the body is looked at.
      expectError(await put(id, {}), 404, 'NOT_FOUND');
    }
    expect(await db(foreignId).businessSetting.count({ where: { key: { contains: 'cap' } } })).toBe(
      0,
    );
  });
});
