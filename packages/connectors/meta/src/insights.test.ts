/** Numbers and live status of campaigns (day 20), on recorded responses. */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createMemoryMetaLimiter,
  createMetaClient,
  leadsOf,
  minorFromDecimal,
  readInsights,
  readLiveCampaign,
  readLiveCampaigns,
  setObjectBudget,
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
const CAMPAIGN = '120210000000010001';
function clientOn(routes: Record<string, Recorded | Recorded[]>) {
  const recorded = fixtureFetch(routes);
  const client = createMetaClient({
    config: TEST_CONFIG,
    fetch: recorded.fetch,
    limiter: createMemoryMetaLimiter(),
    sleep: () => Promise.resolve(),
  });
  return { client, recorded };
}
const DAY = { since: '2026-12-28', until: '2026-12-28', currency: 'INR' };

describe('money and leads', () => {
  it.each([
    ['412.5', 'INR', 41_250],
    ['412', 'INR', 41_200],
    ['0', 'INR', 0],
    ['40.243902', 'INR', 4_024],
    ['0.005', 'INR', 1],
    ['0.29', 'USD', 29],
    // 0.1 + 0.2 in floats would be off by one somewhere; text never is.
    ['1234567.89', 'INR', 123_456_789],
    ['1500', 'JPY', 1_500],
    ['1.2345', 'KWD', 1_235],
  ])('%s %s is %i in the smallest unit', (text, currency, minor) => {
    expect(minorFromDecimal(text, currency)).toBe(minor);
  });

  it('takes Meta’s total of leads, or adds up forms and Pixel; never both', () => {
    const a = (action_type: string, value: string) => ({ action_type, value });
    const form = a('onsite_conversion.lead_grouped', '3');
    const pixel = a('offsite_conversion.fb_pixel_lead', '2');
    expect(leadsOf([a('lead', '5'), form, pixel])).toBe(5);
    expect(leadsOf([form, pixel])).toBe(5);
    expect(leadsOf([a('link_click', '9')])).toBe(0);
  });
});

describe('insights', () => {
  it('asks for all campaigns in one call and reads each row', async () => {
    const { client, recorded } = clientOn({
      [`act_${ACCOUNT}/insights`]: fixture('insights-campaign'),
    });
    const rows = await readInsights(client, TEST_TOKEN, ACCOUNT, {
      ...DAY,
      level: 'campaign',
      campaignIds: [CAMPAIGN, '2'],
    });
    expect(rows).toEqual([
      {
        objectId: CAMPAIGN,
        campaignId: CAMPAIGN,
        date: '2026-12-28',
        spendMinor: 41_250,
        impressions: 10_250,
        reach: 8_200,
        clicks: 61,
        linkClicks: 38,
        leads: 5,
        ctr: '0.595122',
        cpmMinor: 4_024,
        frequency: '1.25',
      },
    ]);
    expect(recorded.urls).toHaveLength(1);
    const query = recorded.urls[0]?.searchParams;
    expect(query?.get('level')).toBe('campaign');
    expect(query?.get('time_increment')).toBe('1');
    expect(query?.get('time_range')).toBe('{"since":"2026-12-28","until":"2026-12-28"}');
    expect(query?.get('filtering')).toBe(
      `[{"field":"campaign.id","operator":"IN","value":["${CAMPAIGN}","2"]}]`,
    );
  });

  it('the whole period: one row per campaign, not one per day', async () => {
    const { client, recorded } = clientOn({
      [`act_${ACCOUNT}/insights`]: fixture('insights-campaign'),
    });
    const [row] = await readInsights(client, TEST_TOKEN, ACCOUNT, {
      ...DAY,
      level: 'campaign',
      campaignIds: [CAMPAIGN],
      wholePeriod: true,
    });
    expect(row?.frequency).toBe('1.25');
    expect(recorded.urls[0]?.searchParams.has('time_increment')).toBe(false);
  });

  it('a row it cannot read is an error, never a smaller spend', async () => {
    const good = fixture('insights-account');
    const [row] = (good.body as { data: object[] }).data;
    const { client } = clientOn({
      [`act_${ACCOUNT}/insights`]: { ...good, body: { data: [{ ...row, spend: 'n/a' }] } },
    });
    await expect(
      readInsights(client, TEST_TOKEN, ACCOUNT, { ...DAY, level: 'account' }),
    ).rejects.toMatchObject({ kind: 'unavailable' });
  });
});

describe('live campaigns', () => {
  it('reads campaigns, ad sets and ads with three calls', async () => {
    const { client, recorded } = clientOn({
      [`act_${ACCOUNT}/campaigns`]: fixture('live-campaigns'),
      [`act_${ACCOUNT}/adsets`]: fixture('live-ad-sets'),
      [`act_${ACCOUNT}/ads`]: fixture('live-ads'),
    });
    const live = await readLiveCampaigns(client, TEST_TOKEN, ACCOUNT, [CAMPAIGN]);
    expect(live.campaigns.get(CAMPAIGN)).toMatchObject({
      status: 'ACTIVE',
      daily_budget: 50_000,
      lifetime_budget: null,
    });
    expect(live.adSets.get('120210000000020001')?.end_time).toBeNull();
    expect(live.ads.size).toBe(1);
    expect(recorded.urls).toHaveLength(3);
  });

  it('one Meta does not know any more is null; an outage is an error', async () => {
    const gone = clientOn({ [CAMPAIGN]: fixture('error-invalid-parameter') });
    expect(await readLiveCampaign(gone.client, TEST_TOKEN, ACCOUNT, CAMPAIGN)).toBeNull();
    const down = clientOn({ [CAMPAIGN]: fixture('error-server') });
    await expect(
      readLiveCampaign(down.client, TEST_TOKEN, ACCOUNT, CAMPAIGN),
    ).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('sends a budget in the smallest unit, under its own name', async () => {
    const { client, recorded } = clientOn({ [`POST ${CAMPAIGN}`]: fixture('object-changed') });
    await setObjectBudget(client, TEST_TOKEN, ACCOUNT, CAMPAIGN, {
      type: 'lifetime',
      amountMinor: 60_000,
    });
    expect(recorded.requests[0]?.form?.get('lifetime_budget')).toBe('60000');
    expect(recorded.requests[0]?.form?.has('daily_budget')).toBe(false);
  });
});
