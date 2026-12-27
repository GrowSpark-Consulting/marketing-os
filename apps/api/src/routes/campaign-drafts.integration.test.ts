/**
 * Campaign drafts, steps 1 and 2, and the targeting search (Week 3 plan day 17; D26, D27), against
 * recorded Meta responses, never live calls. Every route: success, invalid input, wrong role and
 * another business's draft (404). Each rule by itself is tested in packages/gateway
 * campaign-rules.test.ts; here: that the routes save, refuse and re-check as the contract says, that
 * Meta being down blocks nothing it should not, and that nothing is ever created on Meta.
 */
import { randomInt } from 'node:crypto';
import {
  audienceEstimateSchema,
  campaignDraftListSchema,
  campaignDraftSchema,
  connectedAssetsSchema,
  interestSearchResultSchema,
  locationSearchResultSchema,
  metaConnectionSchema,
  savedAudienceListSchema,
  startMetaConnectionResponseSchema,
  type ActivityList,
  type CampaignDraft,
} from '@marketing-os/contracts';
import { fixture, TEST_TOKEN, type Recorded } from '@marketing-os/connector-meta/testing';
import {
  CAMPAIGN_GOAL_FLAGS,
  MINIMUM_BUDGET_RETRY_MS,
  monthlySpendLimitSetting,
  TARGETING_CACHE_MS,
} from '@marketing-os/gateway';
import request from 'supertest';
import { RATE_LIMITS } from '../auth/rate-limit.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createHarness,
  expectError,
  type Harness,
  type TestUser,
} from '../test/accounts-harness.js';

const noLimits = { hit: () => Promise.resolve({ count: 1, resetMs: 60_000 }) };
const h = createHarness({ meta: true, capture: true, rateLimits: noLimits });
const meta = (() => {
  if (h.meta === undefined) throw new Error('meta harness missing');
  return h.meta;
})();
/** A server without a Meta app. */
const plain = createHarness({ rateLimits: noLimits });
/** The same with the real limits. */
const limited = createHarness();

afterAll(async () => {
  await Promise.all([h.close(), plain.close(), limited.close()]);
});

const ACCOUNT = '1001001001';
const down: Recorded = fixture('error-server');
type Routes = Record<string, Recorded | Recorded[]>;

/** Meta's answers for the wizard. */
const TARGETING: Routes = {
  'search?type=adgeolocation': fixture('targeting-locations'),
  'search?type=adgeolocationmeta': fixture('targeting-locations-meta'),
  'search?type=adinterest': fixture('targeting-interests'),
  'search?type=adinterestvalid': fixture('targeting-interests-valid'),
  [`act_${ACCOUNT}/saved_audiences`]: fixture('saved-audiences'),
  [`act_${ACCOUNT}/minimum_budgets`]: fixture('minimum-budgets'),
  [`act_${ACCOUNT}/reachestimate`]: fixture('reach-estimate'),
};
const META_DOWN: Routes = Object.fromEntries(Object.keys(TARGETING).map((path) => [path, down]));

interface Business {
  id: string;
  owner: TestUser;
  editor: TestUser;
  viewer: TestUser;
  call(
    method: 'get' | 'post' | 'patch' | 'put' | 'delete',
    path: string,
    body?: unknown,
    as?: TestUser,
  ): request.Test;
}

let count = 0;

async function newBusiness(on: Harness = h): Promise<Business> {
  count += 1;
  const n = String(count);
  const [owner, editor, viewer] = ['owner', 'editor', 'viewer'].map((role) =>
    on.user(`draft-${role}-${n}`),
  );
  if (!owner || !editor || !viewer) throw new Error('users');
  const id = (await on.createBusiness(owner, `Draft Co ${n}`)).id;
  await on.addMember(id, owner, editor, 'editor');
  await on.addMember(id, owner, viewer, 'viewer');
  return {
    id,
    owner,
    editor,
    viewer,
    call: (method, path, body, as = editor) => {
      const req = request(on.app)
        [method](`/api/v1/businesses/${id}${path}`)
        .set('Authorization', `Bearer ${as.token}`);
      return body === undefined ? req : req.send(body as object);
    },
  };
}

/** Connected to Facebook; `select`: the Owner chose the ad account. */
async function connected(
  options: { select?: boolean; account?: Record<string, unknown> } = {},
): Promise<Business & { assetId: string; brokenAssetId: string }> {
  const b = await newBusiness();
  const active = fixture('ad-account-active');
  meta.setRoutes({
    'oauth/access_token': fixture('oauth-exchange'),
    'me/permissions': fixture('permissions-all'),
    me: {
      status: 200,
      body: {
        id: `8${String(randomInt(100_000_000_000, 999_999_999_999))}`,
        client_business_id: '9876543210',
      },
    },
    '9876543210': fixture('business'),
    debug_token: fixture('debug-token'),
    act_1001001001: { ...active, body: { ...(active.body as object), ...options.account } },
    act_1001001002: fixture('ad-account-disabled'),
    'act_1001001001/adspixels': fixture('adspixels-empty'),
    'act_1001001002/adspixels': fixture('adspixels-empty'),
    'act_1001001001/promote_pages': { status: 200, body: { data: [], paging: {} } },
    'act_1001001002/promote_pages': fixture('error-permission'),
    '2001001001': fixture('page'),
    '2001001001?fields=access_token': fixture('page-token'),
    '3001001001': fixture('ig-user'),
  });
  const started = await b.call('post', '/connections/meta/start', {}, b.owner);
  const url = new URL(startMetaConnectionResponseSchema.parse(started.body).url);
  const done = await b.call(
    'post',
    '/connections/meta/complete',
    { code: 'AQBrecordedCode', state: url.searchParams.get('state') },
    b.owner,
  );
  expect(metaConnectionSchema.parse(done.body).status, JSON.stringify(done.body)).toBe('active');
  await h.deliverEmails();
  const { assets } = connectedAssetsSchema.parse(
    (await b.call('get', '/connections/meta/assets')).body,
  );
  const idOf = (externalId: string) => {
    const asset = assets.find((a) => a.kind === 'ad_account' && a.externalId === externalId);
    if (asset === undefined) throw new Error(`ad account ${externalId} missing`);
    return asset.id;
  };
  const assetId = idOf(ACCOUNT);
  if (options.select !== false) {
    const selected = await b.call(
      'put',
      '/connections/meta/assets/selection',
      { assetIds: [assetId] },
      b.owner,
    );
    expect(selected.status, JSON.stringify(selected.body)).toBe(200);
  }
  meta.setRoutes(TARGETING);
  return { ...b, assetId, brokenAssetId: idOf('1001001002') };
}

async function newDraft(b: Business, body: object = {}): Promise<CampaignDraft> {
  const res = await b.call('post', '/campaign-drafts', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return campaignDraftSchema.parse(res.body);
}
async function save(
  b: Business,
  draft: { id: string },
  step: 'campaign' | 'ad_set',
  body: object,
): Promise<CampaignDraft> {
  const res = await b.call('patch', `/campaign-drafts/${draft.id}/steps/${step}`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return campaignDraftSchema.parse(res.body);
}
async function read(b: Business, draft: { id: string }): Promise<CampaignDraft> {
  const res = await b.call('get', `/campaign-drafts/${draft.id}`, undefined, b.viewer);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return campaignDraftSchema.parse(res.body);
}
const codes = (step: { issues: { path: string; code: string }[] }) =>
  step.issues.map((i) => `${i.path}:${i.code}`);
const warningCodes = (step: { warnings: { code: string }[] }) => step.warnings.map((w) => w.code);
const refusedCodes = (res: { body: unknown }) =>
  (
    res.body as { error: { details: { issues: { path: string; code: string }[] } } }
  ).error.details.issues.map((i) => `${i.path}:${i.code}`);

const setCap = (b: Business, amountMinor: number, currency = 'INR') =>
  h.database.forBusiness(b.id).businessSetting.create({
    data: {
      businessId: b.id,
      key: monthlySpendLimitSetting(ACCOUNT),
      value: { amountMinor, currency },
    },
  });
const activity = async (b: Business, action: string) =>
  ((await b.call('get', `/activity?action=${action}&limit=100`)).body as ActivityList).data;

const CAMPAIGN = {
  name: 'Free dental check-up',
  goal: 'leads',
  specialAdCategories: ['none'],
  budgetType: 'daily',
};
const inr = (amountMinor: number) => ({ amountMinor, currency: 'INR' });
const CHENNAI = { type: 'city', key: '1023191', radiusKm: 25 };

let main: Awaited<ReturnType<typeof connected>>;
let other: Business;

beforeAll(async () => {
  main = await connected();
  other = await newBusiness();
}, 60_000);

describe('starting a draft', () => {
  it('is for the chosen ad account, with its currency and timezone; only "leads" is on', async () => {
    meta.setRoutes({});
    const draft = await newDraft(main, { name: '  Summer offer ' });
    expect(draft).toMatchObject({
      status: 'draft',
      schemaVersion: 1,
      adAccount: {
        assetId: main.assetId,
        externalId: ACCOUNT,
        name: 'Sunrise Dental Ads',
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        warnings: [],
      },
      createdBy: { type: 'user', name: main.editor.name },
    });
    expect(draft.goals.filter((g) => g.available).map((g) => g.goal)).toEqual(['leads']);
    expect(draft.goals).toHaveLength(5);
    expect(draft.steps.campaign.data).toEqual({
      name: 'Summer offer',
      goal: null,
      specialAdCategories: null,
      budgetType: null,
      budgetLevel: 'campaign',
    });
    expect(draft.steps.campaign.status).toBe('incomplete');
    expect(draft.steps.adSet).toMatchObject({
      status: 'not_started',
      issues: [],
      warnings: [],
      savedAt: null,
      data: { ageMin: 18, ageMax: 65, gender: 'all', placements: { mode: 'automatic' } },
    });
    expect(draft.steps.ad).toEqual({
      status: 'not_started',
      issues: [],
      warnings: [],
      savedAt: null,
      available: false,
      data: null,
    });
    // Starting a draft asks Meta nothing.
    expect(meta.requests()).toEqual([]);
    const [entry] = await activity(main, 'campaign_draft.created');
    expect(entry).toMatchObject({
      entity: { type: 'campaign_draft', id: draft.id },
      metadata: { adAccountExternalId: ACCOUNT },
    });
  });

  it('the same Idempotency-Key makes one draft', async () => {
    const send = () =>
      main.call('post', '/campaign-drafts', { name: 'Once' }).set('Idempotency-Key', 'draft-once');
    const first = await send();
    const second = await send();
    expect([first.status, second.status]).toEqual([201, 201]);
    expect((second.body as CampaignDraft).id).toBe((first.body as CampaignDraft).id);
  });

  it('refuses an unknown field, another business’s ad account, one not chosen, and a Viewer', async () => {
    expectError(
      await main.call('post', '/campaign-drafts', { goal: 'leads' }),
      400,
      'VALIDATION_ERROR',
    );
    const elsewhere = await connected();
    const foreign = await main.call('post', '/campaign-drafts', {
      adAccountId: elsewhere.assetId,
    });
    expectError(foreign, 400, 'VALIDATION_ERROR');
    expect(refusedCodes(foreign)).toEqual(['adAccountId:unknown_asset']);
    expectError(
      await main.call('post', '/campaign-drafts', { adAccountId: main.brokenAssetId }),
      409,
      'CONFLICT',
      'ad_account_not_selected',
    );
    expectError(await main.call('post', '/campaign-drafts', {}, main.viewer), 403, 'FORBIDDEN');
  });

  it('needs a Facebook connection and a chosen ad account', async () => {
    expectError(
      await other.call('post', '/campaign-drafts', {}),
      409,
      'CONFLICT',
      'connection_not_active',
    );
    const b = await connected({ select: false });
    expectError(
      await b.call('post', '/campaign-drafts', {}),
      409,
      'CONFLICT',
      'ad_account_not_selected',
    );
  });
});

describe('step 1: the campaign', () => {
  it('saves only the fields sent, lists what is missing and logs field names only', async () => {
    const draft = await newDraft(main);
    const first = await save(main, draft, 'campaign', { name: 'Check-up', budgetType: 'daily' });
    expect(first.steps.campaign.status).toBe('incomplete');
    expect(codes(first.steps.campaign)).toEqual(['goal:required', 'specialAdCategories:required']);
    const second = await save(main, draft, 'campaign', {
      goal: 'leads',
      specialAdCategories: ['none'],
      budgetLevel: 'ad_set',
    });
    expect(second.steps.campaign).toMatchObject({
      status: 'valid',
      issues: [],
      data: { ...CAMPAIGN, name: 'Check-up', budgetLevel: 'ad_set' },
    });
    // Null clears.
    const third = await save(main, draft, 'campaign', { name: null });
    expect(codes(third.steps.campaign)).toEqual(['name:required']);
    expect(await read(main, draft)).toEqual(third);

    const [entry] = await activity(main, 'campaign_draft.step_saved');
    expect(entry?.metadata).toEqual({
      step: 'campaign',
      fields: ['name'],
      stepStatuses: { campaign: 'incomplete', adSet: 'not_started' },
    });
  });

  it('refuses a goal that is not switched on; the flag opens it for this business only', async () => {
    const b = await connected();
    const draft = await newDraft(b);
    const refused = await b.call('patch', `/campaign-drafts/${draft.id}/steps/campaign`, {
      name: 'Chats',
      goal: 'whatsapp_chats',
    });
    expectError(refused, 400, 'VALIDATION_ERROR');
    expect(refusedCodes(refused)).toEqual(['goal:goal_not_available']);
    expect((await read(b, draft)).steps.campaign.savedAt).toBeNull();

    const flags = h.database.forBusiness(b.id).featureFlag;
    const flag = await flags.create({
      data: { businessId: b.id, key: CAMPAIGN_GOAL_FLAGS.whatsapp_chats, enabled: true },
    });
    const saved = await save(b, draft, 'campaign', { ...CAMPAIGN, goal: 'whatsapp_chats' });
    expect(saved.steps.campaign.status).toBe('valid');
    expect((await newDraft(main)).goals.filter((g) => g.available)).toHaveLength(1);
    // Switched off again: the draft says so when it is read, and other fields still save.
    await flags.update({ where: { id: flag.id }, data: { enabled: false } });
    expect(codes((await read(b, draft)).steps.campaign)).toEqual(['goal:goal_not_available']);
    expect(codes((await save(b, draft, 'campaign', { name: 'New' })).steps.campaign)).toEqual([
      'goal:goal_not_available',
    ]);
  });

  it('refuses bad input, a step that is not open or does not exist, and a Viewer', async () => {
    const draft = await newDraft(main);
    const patch = (step: string, body: object, as?: TestUser) =>
      main.call('patch', `/campaign-drafts/${draft.id}/steps/${step}`, body, as);
    for (const body of [
      { specialAdCategories: ['none', 'housing'] },
      { specialAdCategories: ['credit'] },
      { goal: 'sales' },
      { name: '' },
      { status: 'submitted' },
    ]) {
      expectError(await patch('campaign', body), 400, 'VALIDATION_ERROR');
    }
    for (const step of ['ad', 'lead_collection', 'payment', 'review']) {
      expectError(await patch(step, {}), 409, 'CONFLICT', 'step_not_available');
    }
    expectError(await patch('billing', {}), 404, 'NOT_FOUND');
    expectError(await patch('campaign', CAMPAIGN, main.viewer), 403, 'FORBIDDEN');
    expect((await read(main, draft)).steps.campaign.savedAt).toBeNull();
  });
});

describe('step 2: the ad set', () => {
  it('takes places and interests from the search, with Meta’s names, and becomes valid', async () => {
    const b = await connected();
    await setCap(b, 5_000_000);
    const draft = await newDraft(b);
    await save(b, draft, 'campaign', CAMPAIGN);
    const base = `/campaign-drafts/${draft.id}/targeting`;
    const places = locationSearchResultSchema.parse(
      (await b.call('get', `${base}/locations?q=chennai&types=city,zip&countryCode=IN`)).body,
    );
    expect(places.data[0]).toEqual({
      type: 'city',
      key: '1023191',
      name: 'Chennai',
      region: 'Tamil Nadu',
      countryCode: 'IN',
      countryName: 'India',
    });
    const interests = interestSearchResultSchema.parse(
      (await b.call('get', `${base}/interests?q=yoga`)).body,
    );
    expect(interests.data[0]).toEqual({
      id: '6003306084421',
      name: 'Yoga',
      path: ['Interests', 'Fitness and wellness', 'Yoga'],
    });
    const searched = meta.urls().find((u) => u.searchParams.get('type') === 'adgeolocation');
    expect(searched?.searchParams.get('location_types')).toBe('["city","zip"]');

    // Picking what the search showed needs no look-up: only the minimum budget is read.
    meta.setRoutes({ [`act_${ACCOUNT}/minimum_budgets`]: fixture('minimum-budgets') });
    const saved = await save(b, draft, 'ad_set', {
      locations: [CHENNAI],
      interests: [{ id: '6003306084421' }],
      ageMin: 25,
      ageMax: 55,
      gender: 'female',
      placements: { mode: 'manual', platforms: ['instagram'] },
      budget: inr(50_000),
      startsAt: '2099-01-05T09:00',
      endsAt: '2099-01-20T21:30',
    });
    expect(saved.steps.adSet).toMatchObject({
      status: 'valid',
      issues: [],
      warnings: [],
      data: {
        locations: [
          {
            type: 'city',
            key: '1023191',
            name: 'Chennai',
            region: 'Tamil Nadu',
            countryCode: 'IN',
            radiusKm: 25,
          },
        ],
        interests: [{ id: '6003306084421', name: 'Yoga' }],
        budget: inr(50_000),
        startsAt: '2099-01-05T09:00',
        startsAtUtc: '2099-01-05T03:30:00.000Z',
        endsAtUtc: '2099-01-20T16:00:00.000Z',
      },
    });
    expect(meta.requests()).toHaveLength(1);

    // What the draft holds already is not looked up again; null clears.
    meta.setRoutes({});
    const again = await save(b, draft, 'ad_set', { locations: [CHENNAI], interests: null });
    expect(again.steps.adSet.data.interests).toEqual([]);
    expect(again.steps.adSet.data.gender).toBe('female');
    expect(meta.requests()).toEqual([]);
  });

  it('looks up an ID the server has not seen, and refuses one Meta does not know', async () => {
    const b = await connected();
    const draft = await newDraft(b);
    const saved = await save(b, draft, 'ad_set', {
      locations: [
        { type: 'country', key: 'IN' },
        { type: 'zip', key: 'IN:600020' },
      ],
      interests: [{ id: '6003306084421' }],
    });
    expect(saved.steps.adSet.data.locations.map((l) => l.name)).toEqual(['India', '600020']);
    const patch = (body: object) =>
      b.call('patch', `/campaign-drafts/${draft.id}/steps/ad_set`, body);
    const place = await patch({ ageMin: 40, locations: [CHENNAI, { type: 'city', key: '999' }] });
    expectError(place, 400, 'VALIDATION_ERROR');
    expect(refusedCodes(place)).toEqual(['locations.1:unknown_location']);
    const interest = await patch({ interests: [{ id: '6003999999999' }] });
    expect(refusedCodes(interest)).toEqual(['interests.0.id:unknown_interest']);
    const audience = await patch({ savedAudience: { id: '1' } });
    expect(refusedCodes(audience)).toEqual(['savedAudience.id:unknown_saved_audience']);
    for (const body of [
      { locations: [{ type: 'city', name: 'Chennai' }] },
      { locations: [CHENNAI, CHENNAI] },
      { interests: [{ id: '1', name: 'Typed by hand' }] },
      { startsAt: '2026-02-30T09:00' },
      { startsAt: '2026-12-30T09:00:00Z' },
      { budget: { amountMinor: 10.5, currency: 'INR' } },
      { placements: { mode: 'manual', platforms: [] } },
    ]) {
      expectError(await patch(body), 400, 'VALIDATION_ERROR');
    }
    // Nothing of the refused saves stayed.
    expect((await read(b, draft)).steps.adSet.data).toEqual(saved.steps.adSet.data);
  });

  it('uses the address in the Business Brain, and says when there is none', async () => {
    const b = await connected();
    const draft = await newDraft(b);
    const locations = [{ type: 'business_address', radiusKm: 5 }];
    const without = await save(b, draft, 'ad_set', { locations, budget: inr(50_000) });
    expect(codes(without.steps.adSet)).toEqual(['locations.0:business_address_missing']);
    const brain = await b.call(
      'patch',
      '/brain',
      { fields: { 'locations.address': '12 Beach Road, Chennai' } },
      b.owner,
    );
    expect(brain.status, JSON.stringify(brain.body)).toBe(200);
    // Read again: no save needed.
    const { adSet } = (await read(b, draft)).steps;
    expect(adSet.status).toBe('valid');
    expect(adSet.data.locations).toEqual([
      {
        type: 'business_address',
        key: null,
        name: '12 Beach Road, Chennai',
        region: null,
        countryCode: 'IN',
        radiusKm: 5,
      },
    ]);
  });

  it('checks Meta’s minimum, the spend cap and the dates, and saves with the problems listed', async () => {
    const b = await connected();
    const draft = await newDraft(b);
    await save(b, draft, 'campaign', CAMPAIGN);
    const low = await save(b, draft, 'ad_set', { locations: [CHENNAI], budget: inr(5_000) });
    expect(low.steps.adSet.status).toBe('invalid');
    expect(codes(low.steps.adSet)).toEqual(['budget:budget_below_minimum']);
    expect(warningCodes(low.steps.adSet)).toEqual(['monthly_cap_not_set']);
    expect(low.steps.adSet.data.budget).toEqual(inr(5_000));

    const fine = await save(b, draft, 'ad_set', { budget: inr(200_000) });
    expect(fine.steps.adSet.status).toBe('valid');
    // A cap set later counts at once: ₹2,000 × 31 days is over ₹50,000.
    await setCap(b, 5_000_000);
    const over = await read(b, draft);
    expect(codes(over.steps.adSet)).toEqual(['budget:budget_over_monthly_cap']);
    const dates = await save(b, draft, 'ad_set', {
      budget: inr(50_000),
      startsAt: '2020-01-01T09:00',
      endsAt: '2019-01-01T09:00',
      ageMin: 50,
      ageMax: 40,
    });
    expect(codes(dates.steps.adSet)).toEqual([
      'ageMax:age_order',
      'startsAt:start_in_past',
      'endsAt:end_before_start',
    ]);
    // The minimum was read from Meta once.
    const reads = meta.urls().filter((u) => u.pathname.endsWith('/minimum_budgets'));
    expect(reads).toHaveLength(1);
  });

  it('the special ad category of step 1 limits step 2 at once', async () => {
    const draft = await newDraft(main);
    await save(main, draft, 'campaign', CAMPAIGN);
    await save(main, draft, 'ad_set', {
      locations: [{ ...CHENNAI, radiusKm: 17 }],
      ageMin: 25,
      gender: 'male',
      interests: [{ id: '6003306084421' }],
      budget: inr(50_000),
    });
    const housing = await save(main, draft, 'campaign', { specialAdCategories: ['housing'] });
    expect(housing.targetingRules).toMatchObject({ ageLocked: true, minRadiusKm: 25 });
    expect(housing.steps.campaign.status).toBe('valid');
    expect(codes(housing.steps.adSet)).toEqual([
      'locations.0.radiusKm:special_category_radius',
      'ageMin:special_category_age',
      'gender:special_category_gender',
      'interests:special_category_interests',
    ]);
    const list = campaignDraftListSchema.parse((await main.call('get', '/campaign-drafts')).body);
    expect(list.data.find((d) => d.id === draft.id)?.stepStatuses).toMatchObject({
      campaign: 'valid',
      adSet: 'invalid',
    });
  });

  it('amounts and dates are in the ad account’s currency and timezone, with the usual warnings', async () => {
    const b = await connected({
      account: { currency: 'USD', timezone_name: 'America/New_York' },
    });
    const draft = await newDraft(b);
    expect(draft.adAccount).toMatchObject({
      currency: 'USD',
      timezone: 'America/New_York',
      warnings: ['currency_mismatch', 'timezone_mismatch'],
    });
    await setCap(b, 5_000_000);
    const rupees = await save(b, draft, 'ad_set', {
      locations: [CHENNAI],
      budget: inr(50_000),
      startsAt: '2099-01-05T09:00',
    });
    expect(codes(rupees.steps.adSet)).toEqual(['budget:budget_currency']);
    expect(rupees.steps.adSet.data.startsAtUtc).toBe('2099-01-05T14:00:00.000Z');
    const dollars = await save(b, draft, 'ad_set', {
      budget: { amountMinor: 2_000, currency: 'USD' },
    });
    expect(dollars.steps.adSet.status).toBe('valid');
    expect(warningCodes(dollars.steps.adSet)).toEqual(['monthly_cap_other_currency']);
  });

  it('two people saving at the same moment both keep their fields', async () => {
    const draft = await newDraft(main);
    const patches = [{ ageMin: 21 }, { gender: 'female' }, { startsAt: '2099-03-01T10:00' }];
    const results = await Promise.all(
      patches.map((body) => main.call('patch', `/campaign-drafts/${draft.id}/steps/ad_set`, body)),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect((await read(main, draft)).steps.adSet.data).toMatchObject({
      ageMin: 21,
      gender: 'female',
      startsAt: '2099-03-01T10:00',
    });
  });
});

describe('the targeting search', () => {
  it('answers the same search from memory for ten minutes, per business', async () => {
    const b = await connected();
    const draft = await newDraft(b);
    const search = (q: string) =>
      b.call('get', `/campaign-drafts/${draft.id}/targeting/locations?q=${q}`);
    const calls = () => meta.requests().length;
    expect((await search('chennai')).status).toBe(200);
    expect((await search('CHENNAI')).body).toEqual((await search('chennai')).body);
    expect(calls()).toBe(1);
    const elsewhere = await connected();
    const theirs = await newDraft(elsewhere);
    await elsewhere.call('get', `/campaign-drafts/${theirs.id}/targeting/locations?q=chennai`);
    expect(calls()).toBe(1); // setRoutes in connected() started a new count: one new call.
    const before = h.clock.now;
    try {
      h.clock.now = new Date(before.getTime() + TARGETING_CACHE_MS + 1);
      await search('chennai');
      expect(calls()).toBe(2);
    } finally {
      h.clock.now = before;
    }
  });

  it('checks the query and the role', async () => {
    const draft = await newDraft(main);
    const get = (path: string, as?: TestUser) =>
      main.call('get', `/campaign-drafts/${draft.id}/targeting/${path}`, undefined, as);
    for (const path of [
      'locations',
      'locations?q=c',
      'locations?q=chennai&types=planet',
      'locations?q=chennai&countryCode=india',
      'interests?q=',
      'interests?q=yoga&limit=5',
    ]) {
      expectError(await get(path), 400, 'VALIDATION_ERROR');
    }
    for (const path of ['locations?q=chennai', 'interests?q=yoga', 'saved-audiences']) {
      expectError(await get(path, main.viewer), 403, 'FORBIDDEN');
    }
  });

  it('is limited per user, for the searches and the estimate together', async () => {
    const b = await newBusiness(limited);
    const path = '/campaign-drafts/00000000-0000-7000-8000-000000000000';
    const statuses: number[] = [];
    for (let i = 0; i < RATE_LIMITS.metaTargeting.maxPerUser; i += 1) {
      const kind = i % 2 === 0 ? 'targeting/interests?q=yoga' : 'audience-estimate';
      statuses.push((await b.call('get', `${path}/${kind}`)).status);
    }
    expect(new Set(statuses)).toEqual(new Set([404]));
    const over = await b.call('get', `${path}/targeting/locations?q=chennai`);
    expectError(over, 429, 'RATE_LIMITED');
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    // Another member, and the wizard itself, go on.
    expect((await b.call('get', `${path}/audience-estimate`, undefined, b.owner)).status).toBe(404);
    expect((await b.call('get', '/campaign-drafts')).status).toBe(200);
  });

  it('lists saved audiences; one can stand in for the other choices', async () => {
    const draft = await newDraft(main);
    const list = savedAudienceListSchema.parse(
      (await main.call('get', `/campaign-drafts/${draft.id}/targeting/saved-audiences`)).body,
    );
    expect(list.data).toEqual([
      {
        id: '23850000000010001',
        name: 'Adyar families',
        sizeLowerBound: 210000,
        sizeUpperBound: 247000,
      },
      {
        id: '23850000000010002',
        name: 'Past customers lookalike',
        sizeLowerBound: null,
        sizeUpperBound: null,
      },
    ]);
    const saved = await save(main, draft, 'ad_set', {
      savedAudience: { id: '23850000000010001' },
      budget: inr(50_000),
    });
    expect(saved.steps.adSet).toMatchObject({
      status: 'valid',
      data: { savedAudience: { id: '23850000000010001', name: 'Adyar families' } },
    });
    const both = await save(main, draft, 'ad_set', { locations: [CHENNAI] });
    expect(codes(both.steps.adSet)).toEqual(['savedAudience:saved_audience_with_targeting']);
  });
});

describe('the audience estimate', () => {
  const estimateOf = async (b: Business, draft: { id: string }) => {
    const res = await b.call('get', `/campaign-drafts/${draft.id}/audience-estimate`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return audienceEstimateSchema.parse(res.body);
  };
  const nothing = { lowerBound: null, upperBound: null };

  it('sends the saved audience choices and returns Meta’s range', async () => {
    const b = await connected();
    const draft = await newDraft(b);
    expect(await estimateOf(b, draft)).toEqual({ status: 'audience_incomplete', ...nothing });
    // The budget is still missing: that does not matter for the audience.
    await save(b, draft, 'ad_set', { locations: [CHENNAI], ageMin: 25, gender: 'female' });
    const ready = { status: 'ready', lowerBound: 1_200_000, upperBound: 1_400_000 };
    expect(await estimateOf(b, draft)).toEqual(ready);
    expect(await estimateOf(b, draft)).toEqual(ready);
    const sent = meta.urls().filter((u) => u.pathname.endsWith('/reachestimate'));
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]?.searchParams.get('targeting_spec') ?? '')).toEqual({
      geo_locations: { cities: [{ key: '1023191', radius: 25, distance_unit: 'kilometer' }] },
      age_min: 25,
      age_max: 65,
      genders: [2],
    });
    await save(b, draft, 'ad_set', { ageMin: 60, ageMax: 50 });
    expect(await estimateOf(b, draft)).toEqual({ status: 'audience_incomplete', ...nothing });
    expectError(
      await b.call('get', `/campaign-drafts/${draft.id}/audience-estimate`, undefined, b.viewer),
      403,
      'FORBIDDEN',
    );
  });

  it('never blocks: no number from Meta, or no Meta at all, is still a 200', async () => {
    const b = await connected();
    const draft = await newDraft(b);
    await save(b, draft, 'ad_set', { locations: [CHENNAI] });
    meta.setRoutes({
      ...TARGETING,
      [`act_${ACCOUNT}/reachestimate`]: { status: 200, body: { data: { estimate_ready: false } } },
    });
    expect(await estimateOf(b, draft)).toEqual({ status: 'no_estimate', ...nothing });
    await save(b, draft, 'ad_set', { ageMin: 30 });
    meta.setRoutes(META_DOWN);
    expect(await estimateOf(b, draft)).toEqual({ status: 'unavailable', ...nothing });
    meta.setRoutes(TARGETING);
    await save(b, draft, 'ad_set', {
      ageMin: 18,
      locations: null,
      savedAudience: { id: '23850000000010001' },
    });
    expect(await estimateOf(b, draft)).toEqual({
      status: 'ready',
      lowerBound: 210_000,
      upperBound: 247_000,
    });
    await save(b, draft, 'ad_set', { savedAudience: { id: '23850000000010002' } });
    expect(await estimateOf(b, draft)).toEqual({ status: 'no_estimate', ...nothing });
  });
});

describe('when Meta does not answer', () => {
  it('everything that needs no look-up still saves; a new place waits for Meta', async () => {
    const b = await connected();
    const draft = await newDraft(b);
    meta.setRoutes(META_DOWN);
    const saved = await save(b, draft, 'ad_set', { ageMin: 30, budget: inr(100) });
    expect(warningCodes(saved.steps.adSet)).toContain('minimum_budget_unknown');
    expect(codes(saved.steps.adSet)).toEqual(['locations:required']);
    expectError(
      await b.call('patch', `/campaign-drafts/${draft.id}/steps/ad_set`, {
        ageMin: 40,
        locations: [CHENNAI],
      }),
      503,
      'SERVICE_UNAVAILABLE',
      'meta_unavailable',
    );
    expect((await read(b, draft)).steps.adSet.data.ageMin).toBe(30);
    expectError(
      await b.call('get', `/campaign-drafts/${draft.id}/targeting/interests?q=yoga`),
      503,
      'SERVICE_UNAVAILABLE',
      'meta_unavailable',
    );
    // Back again. For a minute saves do not wait for the minimum; then it is read, and the budget
    // turns out to be too low.
    meta.setRoutes(TARGETING);
    const soon = await save(b, draft, 'ad_set', { locations: [CHENNAI] });
    expect(soon.steps.adSet.status).toBe('valid');
    const before = h.clock.now;
    try {
      h.clock.now = new Date(before.getTime() + MINIMUM_BUDGET_RETRY_MS + 1);
      const later = await save(b, draft, 'ad_set', { ageMin: 31 });
      expect(codes(later.steps.adSet)).toEqual(['budget:budget_below_minimum']);
    } finally {
      h.clock.now = before;
    }
  });

  it('a token Facebook no longer accepts asks for a reconnect; the draft stays', async () => {
    const b = await connected();
    const draft = await newDraft(b);
    meta.setRoutes({ search: fixture('error-token-invalid') });
    expectError(
      await b.call('get', `/campaign-drafts/${draft.id}/targeting/interests?q=yoga`),
      409,
      'CONFLICT',
      'meta_reconnect_required',
    );
    const connection = metaConnectionSchema.parse((await b.call('get', '/connections/meta')).body);
    expect(connection).toMatchObject({
      status: 'needs_reconnect',
      reconnectReason: 'token_invalid',
    });
    // Recorded as the system: the Editor who searched changed nothing about the connection.
    const [marked] = await activity(b, 'meta.needs_reconnect');
    expect(marked?.actor).toMatchObject({ type: 'system', userId: null });
    expectError(
      await b.call('get', `/campaign-drafts/${draft.id}/targeting/interests?q=yoga`),
      409,
      'CONFLICT',
      'connection_not_active',
    );
    expect((await save(b, draft, 'campaign', CAMPAIGN)).steps.campaign.status).toBe('valid');
    // Disconnected: the draft still opens, its ad account is just not connected any more.
    await b.call('delete', '/connections/meta', undefined, b.owner);
    expect((await read(b, draft)).adAccount).toMatchObject({ assetId: null, externalId: ACCOUNT });
  });

  it('a server without a Meta app keeps drafts working', async () => {
    const b = await newBusiness(plain);
    const { id } = await plain.database.forBusiness(b.id).campaignDraft.create({
      data: {
        businessId: b.id,
        adAccountExternalId: ACCOUNT,
        adAccountName: 'Sunrise Dental Ads',
        adAccountCurrency: 'INR',
        adAccountTimezone: 'Asia/Kolkata',
        schemaVersion: 1,
        createdByType: 'system',
      },
    });
    expect((await save(b, { id }, 'campaign', CAMPAIGN)).steps.campaign.status).toBe('valid');
    const budget = await save(b, { id }, 'ad_set', { budget: inr(50_000) });
    expect(warningCodes(budget.steps.adSet)).toContain('minimum_budget_unknown');
    expectError(
      await b.call('get', `/campaign-drafts/${id}/targeting/locations?q=chennai`),
      503,
      'SERVICE_UNAVAILABLE',
      'meta_not_configured',
    );
  });
});

describe('the list, deleting, and other businesses', () => {
  it('lists the newest first, page by page', async () => {
    const b = await connected();
    const ids: string[] = [];
    for (const name of ['One', 'Two', 'Three']) ids.unshift((await newDraft(b, { name })).id);
    const page = async (query: string) => {
      const res = await b.call('get', `/campaign-drafts?${query}`, undefined, b.viewer);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return campaignDraftListSchema.parse(res.body);
    };
    const first = await page('limit=2');
    expect(first.data.map((d) => d.name)).toEqual(['Three', 'Two']);
    const second = await page(`limit=2&cursor=${first.nextCursor ?? ''}`);
    expect(second.data.map((d) => d.id)).toEqual(ids.slice(2));
    expect(second.nextCursor).toBeNull();
    expect((await page('status=submitted')).data).toEqual([]);
    expectError(await b.call('get', '/campaign-drafts?status=live'), 400, 'VALIDATION_ERROR');
  });

  it('deletes a draft (not a Viewer); a submitted one can no longer change', async () => {
    const draft = await newDraft(main);
    const path = `/campaign-drafts/${draft.id}`;
    expectError(await main.call('delete', path, undefined, main.viewer), 403, 'FORBIDDEN');
    expect((await main.call('delete', path)).status).toBe(204);
    for (const res of [
      await main.call('get', path),
      await main.call('delete', path),
      await main.call('patch', `${path}/steps/campaign`, CAMPAIGN),
    ]) {
      expectError(res, 404, 'NOT_FOUND');
    }
    const [entry] = await activity(main, 'campaign_draft.deleted');
    expect(entry).toMatchObject({ entity: { id: draft.id }, metadata: {} });

    const submitted = await newDraft(main);
    await h.database
      .forBusiness(main.id)
      .campaignDraft.update({ where: { id: submitted.id }, data: { status: 'submitted' } });
    const locked = `/campaign-drafts/${submitted.id}`;
    for (const res of [
      await main.call('delete', locked),
      await main.call('patch', `${locked}/steps/campaign`, { name: 'Late' }),
    ]) {
      expectError(res, 409, 'CONFLICT', 'draft_submitted');
    }
  });

  it('another business never sees a draft: 404 on every route, and an empty list', async () => {
    const draft = await newDraft(main, { name: 'Private plan' });
    const path = `/campaign-drafts/${draft.id}`;
    for (const res of [
      await other.call('get', path),
      await other.call('delete', path),
      await other.call('patch', `${path}/steps/campaign`, { name: 'Mine' }),
      await other.call('patch', `${path}/steps/ad_set`, { nonsense: true }),
      await other.call('patch', `${path}/steps/ad`, {}),
      await other.call('get', `${path}/targeting/locations?q=c`),
      await other.call('get', `${path}/targeting/interests?q=yoga`),
      await other.call('get', `${path}/targeting/saved-audiences`),
      await other.call('get', `${path}/audience-estimate`),
      await other.call('get', '/campaign-drafts/not-an-id'),
    ]) {
      expectError(res, 404, 'NOT_FOUND');
      expect(JSON.stringify(res.body)).not.toContain('Private plan');
    }
    const list = await other.call('get', '/campaign-drafts');
    expect(campaignDraftListSchema.parse(list.body).data).toEqual([]);
    expect((await read(main, draft)).steps.campaign.data.name).toBe('Private plan');
  });
});

describe('nothing is created on Meta', () => {
  it('a whole wizard run only reads, and neither token nor Meta’s text reaches a log', async () => {
    const b = await connected();
    const draft = await newDraft(b);
    await save(b, draft, 'campaign', CAMPAIGN);
    for (const path of ['locations?q=chennai', 'interests?q=yoga', 'saved-audiences']) {
      await b.call('get', `/campaign-drafts/${draft.id}/targeting/${path}`);
    }
    await save(b, draft, 'ad_set', { locations: [CHENNAI], budget: inr(50_000) });
    await b.call('get', `/campaign-drafts/${draft.id}/audience-estimate`);
    await b.call('delete', `/campaign-drafts/${draft.id}`);
    expect(meta.requests().length).toBeGreaterThanOrEqual(5);
    expect(meta.requests().every((r) => r.method === 'GET')).toBe(true);
    const logs = h.logs.join('\n');
    expect(logs).not.toContain(TEST_TOKEN);
    expect(logs).not.toContain('must never reach our logs');
    expect(h.reported).toEqual([]);
  });
});
