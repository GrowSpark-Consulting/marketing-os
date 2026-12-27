/** Day 17: targeting search, look-ups, minimum budgets and the estimate, on recorded responses. */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createMemoryMetaLimiter,
  createMetaClient,
  GOAL_MAPPING,
  readInterests,
  readLocations,
  readMinimumBudget,
  readReachEstimate,
  readSavedAudiences,
  searchInterests,
  searchLocations,
  targetingSpecOf,
  type TargetingInput,
} from './index.js';
import {
  blockRealFetch,
  fixture,
  fixtureFetch,
  TEST_CONFIG,
  TEST_TOKEN,
  type Recorded,
} from './test-support.js';

beforeAll(() => {
  blockRealFetch();
});

const ACCOUNT = '1001001001';

function clientWith(routes: Record<string, Recorded | Recorded[]>) {
  const recorded = fixtureFetch(routes);
  const keys: string[] = [];
  const limiter = createMemoryMetaLimiter();
  const client = createMetaClient({
    config: TEST_CONFIG,
    fetch: recorded.fetch,
    sleep: () => Promise.resolve(),
    businessKey: () => 'biz',
    limiter: {
      ...limiter,
      tryAcquire: (key, options) => {
        keys.push(key);
        return limiter.tryAcquire(key, options);
      },
    },
  });
  return { client, recorded, keys };
}

describe('the targeting search', () => {
  it('searches places in the ad account’s line of the limiter and drops kinds we do not use', async () => {
    const { client, recorded, keys } = clientWith({
      'search?type=adgeolocation': fixture('targeting-locations'),
    });
    const found = await searchLocations(client, TEST_TOKEN, ACCOUNT, {
      q: 'Chennai',
      types: ['city', 'region', 'zip', 'country'],
      countryCode: 'IN',
    });
    expect(found.map((l) => [l.type, l.key, l.name, l.region, l.countryCode])).toEqual([
      ['city', '1023191', 'Chennai', 'Tamil Nadu', 'IN'],
      ['region', '1757', 'Tamil Nadu', null, 'IN'],
      ['zip', 'IN:600020', '600020', 'Tamil Nadu', 'IN'],
      ['country', 'IN', 'India', null, 'IN'],
    ]);
    const params = recorded.urls[0]?.searchParams;
    expect(params?.get('location_types')).toBe('["city","region","zip","country"]');
    expect(params?.get('country_code')).toBe('IN');
    expect(params?.get('appsecret_proof')).toMatch(/^[0-9a-f]{64}$/);
    // Not under act_{id}/, but still one call at a time for this ad account.
    expect(keys).toEqual(['app', `biz:act_${ACCOUNT}`]);
  });

  it('looks places up by key; keys Meta does not know are missing', async () => {
    const { client, recorded } = clientWith({
      'search?type=adgeolocationmeta': fixture('targeting-locations-meta'),
    });
    const found = await readLocations(client, TEST_TOKEN, ACCOUNT, [
      { type: 'city', key: '1023191' },
      { type: 'country', key: 'IN' },
      { type: 'zip', key: 'IN:600020' },
      { type: 'region', key: '1757' },
    ]);
    expect(found.map((l) => `${l.type}:${l.key}:${l.countryCode ?? ''}`).sort()).toEqual([
      'city:1023191:IN',
      'country:IN:IN',
      'region:1757:IN',
      'zip:IN:600020:IN',
    ]);
    const params = recorded.urls[0]?.searchParams;
    expect(params?.get('cities')).toBe('[1023191]');
    expect(params?.get('countries')).toBe('["IN"]');
    const none = clientWith({
      search: { status: 200, body: { data: { cities: [], countries: {} } } },
    });
    expect(
      await readLocations(none.client, TEST_TOKEN, ACCOUNT, [{ type: 'city', key: '1' }]),
    ).toEqual([]);
  });

  it('searches interests and checks interest IDs', async () => {
    const { client, recorded } = clientWith({
      'search?type=adinterest': fixture('targeting-interests'),
      'search?type=adinterestvalid': fixture('targeting-interests-valid'),
    });
    const found = await searchInterests(client, TEST_TOKEN, ACCOUNT, 'yoga');
    expect(found.map((i) => i.name)).toEqual(['Yoga', 'Physical fitness', 'Yoga Journal']);
    expect(found[2]?.path).toEqual([]);
    expect(
      await readInterests(client, TEST_TOKEN, ACCOUNT, ['6003306084421', '6003999999999']),
    ).toEqual([{ id: '6003306084421', name: 'Yoga' }]);
    expect(recorded.requests.every((r) => r.method === 'GET')).toBe(true);
  });
});

describe('the ad account’s own lists', () => {
  it('reads saved audiences (−1 means no size) and the minimum budget of the currency', async () => {
    const { client } = clientWith({
      [`act_${ACCOUNT}/saved_audiences`]: fixture('saved-audiences'),
      [`act_${ACCOUNT}/minimum_budgets`]: fixture('minimum-budgets'),
    });
    const audiences = await readSavedAudiences(client, TEST_TOKEN, ACCOUNT);
    expect(audiences.map((a) => [a.name, a.lowerBound, a.upperBound])).toEqual([
      ['Adyar families', 210000, 247000],
      ['Past customers lookalike', null, null],
    ]);
    expect(await readMinimumBudget(client, TEST_TOKEN, ACCOUNT, 'INR')).toEqual({
      currency: 'INR',
      impressionsMinor: 9000,
      highFrequencyMinor: 45000,
    });
    expect(await readMinimumBudget(client, TEST_TOKEN, ACCOUNT, 'SGD')).toBeNull();
  });
});

const INPUT: TargetingInput = {
  locations: [
    { type: 'city', key: '1023191', name: 'Chennai', countryCode: 'IN', radiusKm: 25 },
    { type: 'country', key: 'IN', name: 'India', countryCode: 'IN', radiusKm: null },
    {
      type: 'business_address',
      key: null,
      name: '12 Beach Road, Chennai',
      countryCode: 'IN',
      radiusKm: 5,
    },
  ],
  ageMin: 25,
  ageMax: 55,
  gender: 'female',
  interests: [{ id: '6003306084421', name: 'Yoga' }],
  platforms: ['instagram'],
};

describe('the targeting spec and the estimate', () => {
  it('builds Meta’s spec; "all" and automatic placements are left out', () => {
    expect(targetingSpecOf(INPUT)).toEqual({
      geo_locations: {
        countries: ['IN'],
        cities: [{ key: '1023191', radius: 25, distance_unit: 'kilometer' }],
        custom_locations: [
          {
            address_string: '12 Beach Road, Chennai',
            country: 'IN',
            radius: 5,
            distance_unit: 'kilometer',
          },
        ],
      },
      age_min: 25,
      age_max: 55,
      genders: [2],
      flexible_spec: [{ interests: [{ id: '6003306084421', name: 'Yoga' }] }],
      publisher_platforms: ['instagram'],
    });
    const open = targetingSpecOf({ ...INPUT, gender: 'all', interests: [], platforms: null });
    expect(Object.keys(open).sort()).toEqual(['age_max', 'age_min', 'geo_locations']);
  });

  it('reads the bounds; not ready, hidden or missing numbers are null', async () => {
    const path = `act_${ACCOUNT}/reachestimate`;
    const read = (body: unknown) => {
      const { client } = clientWith({ [path]: { status: 200, body } });
      return readReachEstimate(client, TEST_TOKEN, ACCOUNT, targetingSpecOf(INPUT));
    };
    const good = { users_lower_bound: 1200000, users_upper_bound: 1400000, estimate_ready: true };
    expect(await read(fixture('reach-estimate').body)).toEqual({
      lowerBound: 1200000,
      upperBound: 1400000,
    });
    expect(await read({ data: [good] })).toEqual({ lowerBound: 1200000, upperBound: 1400000 });
    expect(await read({ data: { ...good, estimate_ready: false } })).toBeNull();
    expect(await read({ data: { ...good, users_lower_bound: -1 } })).toBeNull();
    expect(await read({ data: [] })).toBeNull();
  });
});

describe('goals', () => {
  it('maps every goal to an objective and an optimisation goal Meta lists for it', () => {
    const rows = Object.entries(GOAL_MAPPING).flatMap(([goal, destinations]) =>
      Object.entries(destinations).map(([destination, meta]) => [
        goal,
        destination,
        meta.objective,
        meta.optimizationGoal,
      ]),
    );
    expect(rows).toEqual([
      ['leads', 'instant_form', 'OUTCOME_LEADS', 'LEAD_GENERATION'],
      ['leads', 'landing_page', 'OUTCOME_LEADS', 'OFFSITE_CONVERSIONS'],
      ['whatsapp_chats', 'whatsapp', 'OUTCOME_ENGAGEMENT', 'CONVERSATIONS'],
      ['website_visits', 'website', 'OUTCOME_TRAFFIC', 'LANDING_PAGE_VIEWS'],
      ['calls', 'phone_call', 'OUTCOME_LEADS', 'QUALITY_CALL'],
      ['followers', 'facebook_page', 'OUTCOME_ENGAGEMENT', 'PAGE_LIKES'],
    ]);
  });
});
