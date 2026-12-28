/** Every rule a campaign draft is checked against (day 17; D26, D27), without a database or Meta. */
import {
  CAMPAIGN_STEP_ISSUE_CODES,
  CAMPAIGN_STEP_WARNING_CODES,
  type CampaignStepData,
  type DraftLocation,
} from '@marketing-os/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import {
  audienceIsReady,
  checkAdSetStep,
  checkCampaignStep,
  EMPTY_AD_SET_STEP,
  EMPTY_CAMPAIGN_STEP,
  targetingRulesOf,
  type DraftFacts,
  type StoredAdSetData,
} from './campaign-rules.js';
import { moneyText, mostSpentInAMonth } from '../ad-spend.js';
import { createTtlCache } from './ttl-cache.js';

/** 27 Dec 2026, 15:30 in India. */
const NOW = new Date('2026-12-27T10:00:00.000Z');
const FACTS: DraftFacts = {
  now: NOW,
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  goals: new Set(['leads']),
  minimum: { impressionsMinor: 9_000, highFrequencyMinor: 45_000 },
  monthlyCap: { amountMinor: 5_000_000, currency: 'INR' },
  otherBudgets: [],
  spend: { at: NOW, actual: null },
  businessAddress: '12 Beach Road, Chennai',
};
const CAMPAIGN: CampaignStepData = {
  name: 'Free check-up',
  goal: 'leads',
  specialAdCategories: ['none'],
  budgetType: 'daily',
  budgetLevel: 'campaign',
};
const CHENNAI: DraftLocation = {
  type: 'city',
  key: '1023191',
  name: 'Chennai',
  region: 'Tamil Nadu',
  countryCode: 'IN',
  radiusKm: 25,
};
const place = (over: Partial<DraftLocation>): DraftLocation => ({ ...CHENNAI, ...over });
const inr = (amountMinor: number) => ({ amountMinor, currency: 'INR' });
const AD_SET: StoredAdSetData = {
  ...EMPTY_AD_SET_STEP,
  locations: [CHENNAI],
  budget: inr(50_000),
};

const AD_STEP_CODES: ReadonlySet<string> = new Set([
  'card_count',
  'image_missing',
  'image_not_ready',
  'image_type',
  'image_too_large',
  'image_too_small',
  'image_shape',
  'image_refused',
  'image_will_be_cropped',
  'text_may_be_cut',
  'call_to_action_not_allowed',
  'method_not_available',
  'lead_form_not_usable',
  'video_missing',
  'video_not_ready',
  'video_type',
  'video_too_large',
  'video_failed',
]);

const seen = new Set<string>();
function check(
  adSet: Partial<StoredAdSetData>,
  campaign: Partial<CampaignStepData> = {},
  facts: Partial<DraftFacts> = {},
) {
  const result = checkAdSetStep(
    { ...AD_SET, ...adSet },
    { ...CAMPAIGN, ...campaign },
    { ...FACTS, ...facts },
  );
  for (const item of [...result.issues, ...result.warnings]) seen.add(item.code);
  return {
    status: result.status,
    issues: result.issues.map((i) => `${i.path}:${i.code}`),
    warnings: result.warnings.map((w) => `${w.path}:${w.code}`),
    messages: [...result.issues, ...result.warnings].map((i) => i.message),
    ready: audienceIsReady(result),
  };
}

afterAll(() => {
  // A code nobody can get is a promise to the frontend that is not kept.
  // The codes of steps 3 and 4 are met in ad-rules.test.ts.
  const all = [...CAMPAIGN_STEP_ISSUE_CODES, ...CAMPAIGN_STEP_WARNING_CODES];
  expect(all.filter((code) => !AD_STEP_CODES.has(code)).sort()).toEqual([...seen].sort());
});

describe('step 1', () => {
  const run = (data: Partial<CampaignStepData>) => {
    const result = checkCampaignStep({ ...CAMPAIGN, ...data }, FACTS);
    for (const issue of result.issues) seen.add(issue.code);
    return { status: result.status, issues: result.issues.map((i) => `${i.path}:${i.code}`) };
  };

  it('needs a name, a goal, the special ad category answer and a budget type', () => {
    expect(run({})).toEqual({ status: 'valid', issues: [] });
    expect(run(EMPTY_CAMPAIGN_STEP)).toEqual({
      status: 'incomplete',
      issues: [
        'name:required',
        'goal:required',
        'specialAdCategories:required',
        'budgetType:required',
      ],
    });
  });

  it('a goal switched off since it was chosen is a problem', () => {
    expect(run({ goal: 'calls' })).toEqual({
      status: 'invalid',
      issues: ['goal:goal_not_available'],
    });
  });
});

describe('step 2: who sees the ad', () => {
  it('needs a location; a saved audience takes its place', () => {
    expect(check({})).toMatchObject({ status: 'valid', issues: [], warnings: [], ready: true });
    expect(check({ locations: [] })).toMatchObject({
      status: 'incomplete',
      issues: ['locations:required'],
      ready: false,
    });
    const savedAudience = { id: '1', name: 'Families' };
    expect(check({ locations: [], savedAudience }).status).toBe('valid');
    for (const own of [
      {},
      { locations: [], gender: 'female' as const },
      { locations: [], ageMin: 20 },
      { locations: [], interests: [{ id: '2', name: 'Yoga' }] },
    ]) {
      expect(check({ savedAudience, ...own }).issues).toEqual([
        'savedAudience:saved_audience_with_targeting',
      ]);
    }
  });

  it('checks ages and the distance around a place', () => {
    expect(check({ ageMin: 17, ageMax: 66 }).issues).toEqual([
      'ageMin:age_out_of_range',
      'ageMax:age_out_of_range',
    ]);
    expect(check({ ageMin: 40, ageMax: 30 }).issues).toEqual(['ageMax:age_order']);
    expect(check({ ageMin: 30, ageMax: 30 }).issues).toEqual([]);
    const radius = (type: DraftLocation['type'], radiusKm: number | null) =>
      check({ locations: [CHENNAI, place({ type, radiusKm })] }).issues;
    expect(radius('city', 16)).toEqual(['locations.1.radiusKm:radius_out_of_range']);
    expect(radius('city', 17)).toEqual([]);
    expect(radius('city', null)).toEqual([]);
    expect(radius('city', 81)).toEqual(['locations.1.radiusKm:radius_out_of_range']);
    expect(radius('business_address', 1)).toEqual([]);
    expect(radius('business_address', 81)).toEqual(['locations.1.radiusKm:radius_out_of_range']);
  });

  it('"our address" needs an address in the Business Brain', () => {
    const locations = [place({ type: 'business_address', key: null, radiusKm: 5 })];
    expect(check({ locations }).issues).toEqual([]);
    expect(check({ locations }, {}, { businessAddress: null })).toMatchObject({
      status: 'invalid',
      issues: ['locations.0:business_address_missing'],
      ready: false,
    });
  });
});

describe('step 2: special ad categories', () => {
  const housing = { specialAdCategories: ['housing' as const] };

  it.each(['housing', 'employment', 'financial_products_services'] as const)(
    '%s: all ages and genders, no interests, saved audiences or postcodes',
    (category) => {
      const special = { specialAdCategories: [category] };
      expect(check({}, special).issues).toEqual([]);
      expect(
        check(
          {
            ageMin: 25,
            gender: 'male',
            interests: [{ id: '2', name: 'Yoga' }],
            locations: [place({ type: 'zip', key: 'IN:600020', radiusKm: null })],
          },
          special,
        ).issues,
      ).toEqual([
        'locations.0:special_category_zip',
        'ageMin:special_category_age',
        'gender:special_category_gender',
        'interests:special_category_interests',
      ]);
      expect(check({ ageMax: 50 }, special).issues).toEqual(['ageMax:special_category_age']);
      expect(
        check({ locations: [], savedAudience: { id: '1', name: 'Families' } }, special).issues,
      ).toEqual(['savedAudience:special_category_saved_audience']);
      expect(targetingRulesOf({ ...CAMPAIGN, ...special })).toEqual({
        ageLocked: true,
        genderLocked: true,
        interestsAllowed: false,
        savedAudiencesAllowed: false,
        zipsAllowed: false,
        minRadiusKm: 25,
        minRadiusKmEurope: 15,
      });
    },
  );

  it('at least 25 km around a place, 15 km in Europe', () => {
    const radius = (
      radiusKm: number | null,
      countryCode: string,
      type: 'city' | 'business_address',
    ) => check({ locations: [place({ type, radiusKm, countryCode })] }, housing).issues;
    const tooSmall = ['locations.0.radiusKm:special_category_radius'];
    expect(radius(24, 'US', 'city')).toEqual(tooSmall);
    expect(radius(24, 'IN', 'city')).toEqual(tooSmall);
    expect(radius(null, 'IN', 'city')).toEqual(tooSmall);
    expect(radius(25, 'US', 'city')).toEqual([]);
    expect(radius(17, 'DE', 'city')).toEqual([]);
    expect(radius(14, 'GB', 'business_address')).toEqual(tooSmall);
    expect(radius(15, 'GB', 'business_address')).toEqual([]);
  });

  it('social issues: no limits on the audience, but not in the EU', () => {
    const social = { specialAdCategories: ['issues_elections_politics' as const] };
    expect(check({ ageMin: 30, gender: 'female' }, social).issues).toEqual([]);
    expect(targetingRulesOf({ ...CAMPAIGN, ...social }).ageLocked).toBe(false);
    expect(check({ locations: [CHENNAI, place({ countryCode: 'FR' })] }, social).issues).toEqual([
      'locations.1:special_category_not_allowed_in_eu',
    ]);
    expect(check({ locations: [place({ countryCode: 'GB' })] }, social).issues).toEqual([]);
  });
});

describe('step 2: budget', () => {
  it('needs one, in the ad account’s currency, at or above Meta’s minimum', () => {
    expect(check({ budget: null })).toMatchObject({
      status: 'incomplete',
      issues: ['budget:required'],
      ready: true,
    });
    expect(check({ budget: { amountMinor: 50_000, currency: 'USD' } }).issues).toEqual([
      'budget:budget_currency',
    ]);
    const low = check({ budget: inr(8_999) });
    expect(low.issues).toEqual(['budget:budget_below_minimum']);
    expect(low.messages[0]).toBe('Facebook needs at least ₹90 a day for this ad account.');
    expect(check({ budget: inr(9_000) })).toMatchObject({
      status: 'valid',
      warnings: ['budget:budget_may_be_too_low'],
    });
    expect(check({ budget: inr(45_000) }).warnings).toEqual([]);
  });

  it('warns when Meta’s minimum is not known; zero is never enough', () => {
    expect(check({ budget: inr(100) }, {}, { minimum: null })).toMatchObject({
      status: 'valid',
      warnings: ['budget:minimum_budget_unknown'],
    });
    expect(check({ budget: inr(0) }, {}, { minimum: null }).issues).toEqual([
      'budget:budget_below_minimum',
    ]);
  });

  it('a total budget is compared as a whole, with a warning per day', () => {
    const total = { budgetType: 'lifetime' as const };
    const tenDays = { endsAt: '2027-01-06T15:30' };
    expect(check({ budget: inr(8_999), ...tenDays }, total).issues).toEqual([
      'budget:budget_below_minimum',
    ]);
    expect(check({ budget: inr(400_000), ...tenDays }, total).warnings).toEqual([
      'budget:budget_may_be_too_low',
    ]);
    expect(check({ budget: inr(450_000), ...tenDays }, total).warnings).toEqual([]);
  });

  it('is not above the monthly ad spend cap', () => {
    // ₹50,000 a month: ₹1,612.90 a day without an end.
    expect(check({ budget: inr(161_290) }).issues).toEqual([]);
    const over = check({ budget: inr(161_291) });
    expect(over.issues).toEqual(['budget:budget_over_monthly_cap']);
    expect(over.messages[0]).toContain('₹50,000.21');
    expect(over.messages[0]).toContain('₹50,000.');
    // The same amount a day for ten days is fine.
    expect(check({ budget: inr(161_291), endsAt: '2027-01-06T09:00' }).issues).toEqual([]);
    expect(check({}, {}, { monthlyCap: null })).toMatchObject({
      status: 'valid',
      warnings: ['budget:monthly_cap_not_set'],
    });
    expect(check({}, {}, { monthlyCap: { amountMinor: 1, currency: 'USD' } }).warnings).toEqual([
      'budget:monthly_cap_other_currency',
    ]);
  });

  it('counts the most one calendar month could cost', () => {
    const most = (type: 'daily' | 'lifetime', start: string, end: string | null, zone = 'UTC') =>
      mostSpentInAMonth({
        amountMinor: 100,
        type,
        start: new Date(start),
        end: end === null ? null : new Date(end),
        timezone: zone,
      });
    expect(most('daily', '2027-01-01T00:00:00Z', null)).toBe(3100);
    // 27–31 December and 1–5 January.
    expect(most('daily', '2026-12-27T10:00:00Z', '2027-01-05T10:00:00Z')).toBe(500);
    // An end at midnight does not start another day.
    expect(most('daily', '2027-02-01T00:00:00Z', '2027-02-11T00:00:00Z')).toBe(1000);
    // February, then a whole March.
    expect(most('daily', '2027-02-01T00:00:00Z', '2027-06-01T00:00:00Z')).toBe(3100);
    expect(most('daily', '2027-02-01T00:00:00Z', '2027-03-01T00:00:00Z')).toBe(2800);
    // Ten days, five in each month: half of it.
    expect(most('lifetime', '2026-12-27T10:00:00Z', '2027-01-05T10:00:00Z')).toBe(50);
    expect(most('lifetime', '2027-01-04T00:00:00Z', '2027-01-09T00:00:00Z')).toBe(100);
    // The day is the ad account's: 20:00 UTC on 31 January is already February in India.
    expect(most('daily', '2027-01-31T20:00:00Z', '2027-02-02T20:00:00Z', 'Asia/Kolkata')).toBe(300);
  });

  it('writes money in plain text', () => {
    expect(moneyText(inr(150_000))).toBe('₹1,500');
    expect(moneyText(inr(150_050))).toBe('₹1,500.50');
    expect(moneyText({ amountMinor: 500, currency: 'JPY' })).toMatch(/500$/);
  });
});

describe('step 2: dates', () => {
  const total = { budgetType: 'lifetime' as const };

  it('starts now or later, in the ad account’s timezone', () => {
    expect(check({ startsAt: '2026-12-27T15:30' }).issues).toEqual([]);
    expect(check({ startsAt: '2026-12-27T15:29' }).issues).toEqual(['startsAt:start_in_past']);
    // The same wall-clock time is still ahead in New York.
    expect(
      check({ startsAt: '2026-12-27T15:29' }, {}, { timezone: 'America/New_York' }).issues,
    ).toEqual([]);
  });

  it('ends after the start; a total budget needs an end, a daily one more than 24 hours', () => {
    expect(check({ startsAt: '2027-01-02T09:00', endsAt: '2027-01-02T09:00' }).issues).toEqual([
      'endsAt:end_before_start',
    ]);
    expect(check({ endsAt: '2026-12-26T09:00' }).issues).toEqual(['endsAt:end_before_start']);
    expect(check({ startsAt: '2027-01-02T09:00', endsAt: '2027-01-03T09:00' }).issues).toEqual([
      'endsAt:run_too_short',
    ]);
    expect(check({ startsAt: '2027-01-02T09:00', endsAt: '2027-01-03T09:01' }).issues).toEqual([]);
    expect(check({}, total).issues).toEqual(['endsAt:end_required']);
    expect(
      check({ startsAt: '2027-01-02T09:00', endsAt: '2027-01-02T18:00' }, total).issues,
    ).toEqual([]);
  });
});

describe('the memory of Meta’s answers', () => {
  it('forgets after its time and never grows past its size', () => {
    let at = 0;
    const cache = createTtlCache<number>({ ttlMs: 100, maxEntries: 2, now: () => new Date(at) });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    expect([cache.get('a'), cache.get('b'), cache.get('c')]).toEqual([undefined, 2, 3]);
    at = 100;
    expect(cache.get('c')).toBeUndefined();
  });
});
