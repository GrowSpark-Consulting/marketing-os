/**
 * The Meta Ads dashboard and "Explain" (Week 3 plan day 21; V1 plan 3.1, 3.9; D31), on the real database.
 * Meta is not connected here at all: every number comes from our own tables. The nightly read of the
 * 7-day frequency is in campaign-management.integration.test.ts, another business's data also in
 * business-routes.isolation.test.ts.
 */
import {
  META_DASHBOARD_METRICS,
  metaDashboardSchema,
  metaMetricExplanationSchema,
  type MetaDashboard,
  type MetaMetricExplanation,
} from '@marketing-os/contracts';
import { FATIGUE_WARNING_SETTING, monthlySpendLimitSetting } from '@marketing-os/gateway';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectError } from '../test/accounts-harness.js';
import { createCampaignHarness, inr, type Business } from '../test/campaign-harness.js';

const { h, newBusiness } = createCampaignHarness();
afterAll(() => h.close());
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** 14 January 2027, 17:30 in India. */
const NOW = new Date('2027-01-14T12:00:00.000Z');
const INDIA = { adAccountExternalId: '501', currency: 'INR', timezone: 'Asia/Kolkata' };
const NEW_YORK = { adAccountExternalId: '502', currency: 'USD', timezone: 'America/New_York' };
type Account = typeof INDIA;
const usd = (amountMinor: number) => ({ amountMinor, currency: 'USD' });

beforeEach(() => {
  h.clock.now = NOW;
  h.aiProvider.reset();
});

const db = (b: Business) => h.database.forBusiness(b.id);
const day = (from: string, add: number) =>
  new Date(Date.parse(from) + add * 86_400_000).toISOString().slice(0, 10);

let ids = 0;
async function campaign(
  b: Business,
  name: string,
  { account = INDIA, ...more }: { account?: Account } & Record<string, unknown> = {},
) {
  ids += 1;
  const draft = await db(b).campaignDraft.create({
    data: {
      businessId: b.id,
      adAccountExternalId: account.adAccountExternalId,
      adAccountName: 'Ads',
      adAccountCurrency: account.currency,
      adAccountTimezone: account.timezone,
      schemaVersion: 1,
      createdByType: 'system',
    },
  });
  const row = await db(b).campaign.create({
    data: {
      businessId: b.id,
      draftId: draft.id,
      status: 'active',
      name,
      goal: 'leads',
      leadMethod: 'instant_form',
      ...account,
      adAccountName: `Ads ${account.currency}`,
      budgetMinor: 50_000n,
      budgetType: 'daily',
      budgetLevel: 'campaign',
      requestedByType: 'system',
      metaCampaignId: `9${String(ids).padStart(9, '0')}`,
      activatedAt: new Date('2027-01-04T12:00:00.000Z'),
      ...more,
    },
  });
  return { id: row.id, meta: row.metaCampaignId ?? '', account };
}
type Row = Awaited<ReturnType<typeof campaign>>;

interface Numbers {
  spend?: number;
  impressions?: number;
  reach?: number;
  clicks?: number;
  leads?: number;
}
const metric = (
  b: Business,
  account: Account,
  date: string,
  n: Numbers,
  more: { level: 'account' | 'campaign' | 'ad'; metaObjectId: string; campaignId?: string },
) => ({
  businessId: b.id,
  adAccountExternalId: account.adAccountExternalId,
  currency: account.currency,
  date: new Date(date),
  spendMinor: BigInt(n.spend ?? 0),
  impressions: BigInt(n.impressions ?? 0),
  reach: BigInt(n.reach ?? 0),
  // `clicks` of these tests are link clicks; every click is twice as many.
  clicks: BigInt(2 * (n.clicks ?? 0)),
  linkClicks: BigInt(n.clicks ?? 0),
  leads: n.leads ?? 0,
  ctr: 0,
  cpmMinor: 0n,
  frequency: 0,
  syncedAt: NOW,
  ...more,
});
const numbers = (b: Business, c: Row, date: string, n: Numbers) =>
  db(b).adMetricsDaily.create({
    data: metric(b, c.account, date, n, {
      level: 'campaign',
      metaObjectId: c.meta,
      campaignId: c.id,
    }),
  });
const accountSpend = (b: Business, account: Account, date: string, spend: number, at = NOW) =>
  db(b).adMetricsDaily.create({
    data: {
      ...metric(
        b,
        account,
        date,
        { spend },
        {
          level: 'account',
          metaObjectId: account.adAccountExternalId,
        },
      ),
      syncedAt: at,
    },
  });
const setting = (b: Business, key: string, value: object) =>
  db(b).businessSetting.upsert({
    where: { businessId_key: { businessId: b.id, key } },
    create: { businessId: b.id, key, value },
    update: { value },
  });

const WEEK = { from: '2027-01-08', to: '2027-01-14' };
const query = (period: object) => new URLSearchParams(period as Record<string, string>).toString();
async function dashboard(b: Business, period: object = WEEK): Promise<MetaDashboard> {
  const res = await b.call('get', `/meta/dashboard?${query(period)}`, undefined, b.viewer);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return metaDashboardSchema.parse(res.body);
}

describe('the numbers', () => {
  let b: Business;
  let one: Row;
  let two: Row;
  let dollars: Row;
  beforeAll(async () => {
    h.clock.now = NOW;
    b = await newBusiness();
    one = await campaign(b, 'Check-up');
    two = await campaign(b, 'Whitening', { status: 'paused' });
    dollars = await campaign(b, 'Tourists', { account: NEW_YORK });
    // The days at both ends of the period and of the one before, and one day outside each.
    await numbers(b, one, '2026-12-31', { spend: 999_999, impressions: 1, reach: 1, leads: 99 });
    await numbers(b, one, '2027-01-01', {
      spend: 10_000,
      impressions: 1000,
      reach: 800,
      clicks: 10,
    });
    await numbers(b, one, '2027-01-07', {
      spend: 20_000,
      impressions: 1000,
      reach: 1000,
      clicks: 20,
      leads: 2,
    });
    await numbers(b, one, '2027-01-08', {
      spend: 30_000,
      impressions: 2000,
      reach: 1600,
      clicks: 40,
      leads: 5,
    });
    await numbers(b, two, '2027-01-08', {
      spend: 15_000,
      impressions: 1000,
      reach: 400,
      clicks: 5,
      leads: 0,
    });
    await numbers(b, one, '2027-01-14', {
      spend: 6_001,
      impressions: 1000,
      reach: 1000,
      clicks: 5,
      leads: 1,
    });
    await numbers(b, one, '2027-01-15', { spend: 999_999, impressions: 1, reach: 1, leads: 99 });
    await numbers(b, dollars, '2027-01-10', {
      spend: 5_000,
      impressions: 500,
      reach: 500,
      clicks: 9,
      leads: 3,
    });
    // The ad set and the ad have the same numbers again: they are not counted twice.
    await db(b).adMetricsDaily.create({
      data: metric(
        b,
        INDIA,
        '2027-01-08',
        { spend: 45_000, leads: 5 },
        {
          level: 'ad',
          metaObjectId: '777',
          campaignId: one.id,
        },
      ),
    });
  });

  it('adds up exactly the days asked for, per currency, never converted', async () => {
    const view = await dashboard(b);
    expect(view.period).toEqual(WEEK);
    expect(view.previousPeriod).toEqual({ from: '2027-01-01', to: '2027-01-07' });
    expect(view.currencies.map((c) => c.currency)).toEqual(['INR', 'USD']);
    const [rupees, dollar] = view.currencies;
    expect(rupees?.totals).toEqual({
      spent: inr(51_001),
      impressions: 4000,
      // 2,000 people on the 8th and 1,000 on the 14th.
      dailyReach: 1500,
      dailyFrequency: 1.33,
      clicks: 50,
      allClicks: 100,
      ctr: 1.25,
      cpm: inr(12_750),
      leads: 6,
      costPerLead: inr(8_500),
    });
    expect(dollar?.totals).toMatchObject({ spent: usd(5_000), leads: 3, costPerLead: usd(1_667) });
  });

  it('compares with as many days right before; nothing to compare with is null', async () => {
    const [rupees, dollar] = (await dashboard(b)).currencies;
    expect(rupees?.previous).toMatchObject({ spent: inr(30_000), clicks: 30, leads: 2, ctr: 1.5 });
    expect(rupees?.change).toEqual({
      spent: 70,
      impressions: 100,
      dailyReach: 66.7,
      dailyFrequency: 19.8,
      clicks: 66.7,
      ctr: -16.7,
      cpm: -15,
      leads: 200,
      costPerLead: -43.3,
    });
    expect(dollar?.previous).toMatchObject({ spent: usd(0), dailyFrequency: null, cpm: null });
    expect(Object.values(dollar?.change ?? {})).toEqual(META_DASHBOARD_METRICS.map(() => null));
  });

  it('by day: every day, zeros too; by campaign: the most spent first', async () => {
    const [rupees] = (await dashboard(b)).currencies;
    expect(rupees?.byDay.map((d) => [d.date, d.spent.amountMinor, d.leads])).toEqual([
      ['2027-01-08', 45_000, 5],
      ['2027-01-09', 0, 0],
      ['2027-01-10', 0, 0],
      ['2027-01-11', 0, 0],
      ['2027-01-12', 0, 0],
      ['2027-01-13', 0, 0],
      ['2027-01-14', 6_001, 1],
    ]);
    expect(rupees?.byDay[0]?.costPerLead).toEqual(inr(9_000));
    expect(rupees?.campaigns).toMatchObject([
      { campaignId: one.id, spent: inr(36_001), leads: 6, status: 'active' },
      { campaignId: two.id, spent: inr(15_000), leads: 0, costPerLead: null, status: 'paused' },
    ]);
    expect(rupees?.moreCampaigns).toBe(0);
  });

  it('a period without numbers still shows what runs now, not what is over', async () => {
    const view = await dashboard(b, { from: '2026-10-01', to: '2026-10-01' });
    expect(view.currencies.flatMap((c) => c.campaigns.map((x) => x.name)).sort()).toEqual([
      'Check-up',
      'Tourists',
    ]);
  });

  it('without days: the last 30 where the business is, today included', async () => {
    // 01:30 on the 15th in India, still the 14th in UTC.
    h.clock.now = new Date('2027-01-14T20:00:00.000Z');
    const view = await dashboard(b, {});
    expect(view.period).toEqual({ from: '2026-12-17', to: '2027-01-15' });
    expect(view.currencies[0]?.byDay).toHaveLength(30);
  });

  it('refuses half a period, days in the wrong order and more than 366 days', async () => {
    for (const period of [
      { from: '2027-01-01' },
      { from: '2027-01-02', to: '2027-01-01' },
      { from: '2026-01-01', to: '2027-01-02' },
      { ...WEEK, currency: 'INR' },
    ]) {
      const res = await b.call('get', `/meta/dashboard?${query(period)}`);
      expectError(res, 400, 'VALIDATION_ERROR');
    }
  });

  it('is empty for a new business, and 404 for someone else’s', async () => {
    const other = await newBusiness();
    expect(await dashboard(other)).toMatchObject({
      syncedAt: null,
      currencies: [],
      adAccounts: [],
      latestLeads: [],
    });
    expectError(await b.call('get', '/meta/dashboard', undefined, other.owner), 404, 'NOT_FOUND');
  });
});

describe('best and worst', () => {
  it('only campaigns with at least 5 leads, by cost per lead; otherwise plain words why not', async () => {
    const b = await newBusiness();
    const add = async (name: string, spend: number, leads: number) => {
      const c = await campaign(b, name);
      await numbers(b, c, '2027-01-10', { spend, leads, impressions: 100, reach: 100 });
    };
    const ranking = async () => {
      const [part] = (await dashboard(b)).currencies;
      return [part?.best?.name ?? null, part?.worst?.name ?? null, part?.bestWorstNote ?? null];
    };
    // Four leads for almost nothing prove nothing.
    await add('Lucky', 100, 4);
    expect(await ranking()).toEqual([null, null, expect.stringContaining('No campaign has 5')]);
    await add('Five', 50_000, 5);
    expect(await ranking()).toEqual(['Five', null, expect.stringContaining('Only one campaign')]);
    await add('Many', 40_000, 10);
    await add('Dear', 90_000, 6);
    expect(await ranking()).toEqual(['Many', 'Dear', null]);
    const [part] = (await dashboard(b)).currencies;
    expect(part?.best).toMatchObject({ leads: 10, costPerLead: inr(4_000) });
  });
});

describe('seen too often', () => {
  let b: Business;
  /** Click rates of two weeks (per 1,000 impressions), and the frequency that ends yesterday. */
  async function seen(
    name: string,
    frequency: number,
    before: number,
    last: number,
    more: Record<string, unknown> = {},
  ) {
    const c = await campaign(b, name, {
      frequencyLast7Days: frequency,
      frequencyUntil: new Date('2027-01-13'),
      ...more,
    });
    const week = { impressions: 1000, reach: 500 };
    await numbers(b, c, '2026-12-31', { ...week, clicks: before });
    await numbers(b, c, '2027-01-06', { ...week, clicks: before });
    await numbers(b, c, '2027-01-07', { ...week, clicks: last });
    await numbers(b, c, '2027-01-13', { ...week, clicks: last });
    // Today is not over: it does not count.
    await numbers(b, c, '2027-01-14', { ...week, clicks: 900 });
  }
  const warned = async () => {
    const [part] = (await dashboard(b)).currencies;
    return new Map(part?.campaigns.map((c) => [c.name, c]) ?? []);
  };
  beforeAll(async () => {
    h.clock.now = NOW;
    b = await newBusiness();
    await seen('Tired', 3.01, 100, 80);
    await seen('Exactly three', 3, 100, 50);
    await seen('Still clicked', 5, 100, 81);
    await seen('Paused', 5, 100, 50, { status: 'paused' });
    await seen('Old number', 5, 100, 50, { frequencyUntil: new Date('2027-01-11') });
    await campaign(b, 'Never read');
  });

  it('warns above 3 and from 20 % fewer clicks; both are needed', async () => {
    const campaigns = await warned();
    expect(campaigns.get('Tired')).toMatchObject({
      frequencyLast7Days: 3.01,
      fatigue: { frequency: 3.01, ctr: 8, previousCtr: 10, ctrDropPercent: 20 },
    });
    expect(campaigns.get('Tired')?.fatigue?.message).toContain('20 % less than the week before');
    expect([...campaigns.values()].filter((c) => c.fatigue !== null)).toHaveLength(1);
    expect(campaigns.get('Paused')?.frequencyLast7Days).toBe(5);
    expect(campaigns.get('Old number')?.frequencyLast7Days).toBeNull();
    expect(campaigns.get('Never read')?.frequencyLast7Days).toBeNull();
  });

  it('the numbers of the rule are settings of the business; new businesses get them', async () => {
    const key = FATIGUE_WARNING_SETTING;
    expect(await db(b).businessSetting.findFirst({ where: { key } })).toMatchObject({
      value: { frequencyAbove: 3, ctrDropPercent: 20 },
    });
    await setting(b, key, { frequencyAbove: 2.9, ctrDropPercent: 19 });
    const campaigns = await warned();
    expect([...campaigns.values()].filter((c) => c.fatigue !== null).map((c) => c.name)).toEqual(
      expect.arrayContaining(['Tired', 'Exactly three', 'Still clicked']),
    );
    // Unreadable: the default again.
    await setting(b, key, { frequencyAbove: 'often' });
    expect([...(await warned()).values()].filter((c) => c.fatigue !== null)).toHaveLength(1);
  });
});

describe('spend against the budget and the limit', () => {
  it('a campaign: since it started, against an even spend', async () => {
    const b = await newBusiness();
    const start = new Date('2027-01-04T12:00:00.000Z');
    const run = async (name: string, spend: number, more: Record<string, unknown> = {}) => {
      const c = await campaign(b, name, { activatedAt: start, ...more });
      // Before the period shown: it counts all the same.
      await numbers(b, c, '2027-01-05', { spend, impressions: 10, reach: 10 });
    };
    // Ten days at 500.00 a day: 5,000.00.
    await accountSpend(b, INDIA, '2027-01-14', 1);
    await run('Even', 400_000);
    await run('Slow', 399_999);
    await run('Fast', 600_001);
    await run('Total', 100_000, {
      budgetType: 'lifetime',
      budgetMinor: 400_000n,
      endsAt: new Date('2027-01-24T12:00:00.000Z'),
    });
    await run('New', 1_000, { activatedAt: new Date('2027-01-13T12:00:01.000Z') });
    await run('Paused', 1_000, { status: 'paused' });
    await run('Planned', 400_000, {
      activatedAt: new Date('2027-01-01'),
      startsAt: start,
    });
    const [part] = (await dashboard(b)).currencies;
    const pacing = (name: string) => part?.campaigns.find((c) => c.name === name)?.pacing ?? null;
    expect(pacing('Even')).toEqual({
      budget: inr(50_000),
      budgetType: 'daily',
      spent: inr(400_000),
      expected: inr(500_000),
      percent: 80,
      pace: 'on_track',
    });
    expect(pacing('Slow')).toMatchObject({ percent: 79, pace: 'slow' });
    expect(pacing('Fast')?.pace).toBe('fast');
    expect(pacing('Total')).toMatchObject({ expected: inr(200_000), percent: 50, pace: 'slow' });
    expect(pacing('Planned')).toMatchObject({ expected: inr(500_000), pace: 'on_track' });
    expect(pacing('New')).toBeNull();
    expect(pacing('Paused')).toBeNull();
  });

  it('the month of the whole ad account: 80, 90, 100 % of the limit, and where it ends up', async () => {
    const b = await newBusiness();
    await campaign(b, 'Check-up');
    await accountSpend(b, INDIA, '2026-12-31', 9_000_000);
    await accountSpend(b, INDIA, '2027-01-01', 700_000);
    await accountSpend(b, INDIA, '2027-01-14', 100_000);
    const month = async () => (await dashboard(b)).adAccounts[0]?.month;
    // 13 days and 17.5 hours of 31.
    expect(await month()).toEqual({
      month: '2027-01',
      spent: inr(800_000),
      limit: null,
      percentUsed: null,
      warningLevel: null,
      limitReached: false,
      percentOfMonth: 44,
      pace: null,
      projected: inr(1_806_373),
    });
    const at = async (amountMinor: number) => {
      const key = monthlySpendLimitSetting(INDIA.adAccountExternalId);
      await setting(b, key, { amountMinor, currency: 'INR' });
      const found = await month();
      return [found?.percentUsed, found?.warningLevel, found?.limitReached, found?.pace];
    };
    expect(await at(1_800_000)).toEqual([44, null, false, 'on_track']);
    expect(await at(10_000_000)).toEqual([8, null, false, 'slow']);
    expect(await at(1_000_000)).toEqual([80, 80, false, 'fast']);
    expect(await at(880_000)).toEqual([90, 90, false, 'fast']);
    expect(await at(800_000)).toEqual([100, 100, true, 'fast']);
  });

  it('each ad account has its own days: a month begins where the ad account is', async () => {
    const b = await newBusiness();
    await campaign(b, 'Here');
    await campaign(b, 'There', { account: NEW_YORK });
    // 07:30 on 1 February in India; 21:00 on 31 January in New York.
    h.clock.now = new Date('2027-02-01T02:00:00.000Z');
    await accountSpend(b, INDIA, '2027-01-31', 500_000, h.clock.now);
    await accountSpend(b, INDIA, '2027-02-01', 1_000, h.clock.now);
    await accountSpend(b, NEW_YORK, '2027-01-31', 7_000, h.clock.now);
    const { adAccounts } = await dashboard(b);
    expect(new Map(adAccounts.map((a) => [a.currency, a.month]))).toEqual(
      new Map([
        // Not a full day yet: it counts as one, and has no pace.
        [
          'INR',
          expect.objectContaining({
            month: '2027-02',
            spent: inr(1_000),
            percentOfMonth: 1,
            pace: null,
            projected: inr(28_000),
          }),
        ],
        ['USD', expect.objectContaining({ month: '2027-01', spent: usd(7_000) })],
      ]),
    );
  });
});

describe('the newest leads', () => {
  it('ten, newest first, with names as in the inbox and nothing more about the person', async () => {
    const b = await newBusiness();
    const c = await campaign(b, 'Check-up');
    const contact = await db(b).contact.create({
      data: {
        businessId: b.id,
        name: 'Asha Kumar',
        phone: '+919840012345',
        email: 'asha@example.com',
        source: 'ad_lead',
        createdByType: 'system',
      },
    });
    for (let i = 0; i < 12; i += 1) {
      await db(b).metaLead.create({
        data: {
          businessId: b.id,
          metaLeadId: `88${String(i)}`,
          metaFormId: '99',
          metaPageId: '11',
          metaCampaignId: i === 11 ? c.meta : '404',
          contactId: i === 11 ? contact.id : null,
          contactOutcome: i === 11 ? 'created' : 'no_contact',
          via: 'webhook',
          submittedAt: new Date(NOW.getTime() - (12 - i) * 60_000),
          receivedAt: NOW,
        },
      });
    }
    const { latestLeads } = await dashboard(b);
    expect(latestLeads).toHaveLength(10);
    expect(latestLeads[0]).toMatchObject({
      contact: { id: contact.id, name: 'Asha Kumar' },
      campaign: { id: c.id, name: 'Check-up' },
      contactOutcome: 'created',
    });
    expect(latestLeads[1]).toMatchObject({ contact: null, campaign: null, formName: null });
    expect(JSON.stringify(latestLeads)).not.toMatch(/98400|asha@/);
  });
});

describe('a realistic amount', () => {
  it('50 campaigns with 90 days, next to another business of the same size: right and quick', async () => {
    const [b, other] = [await newBusiness(), await newBusiness()];
    const first = '2026-10-17';
    for (const business of [b, other]) {
      const rows: Row[] = [];
      for (let i = 0; i < 50; i += 1) rows.push(await campaign(business, `Campaign ${String(i)}`));
      for (const level of ['campaign', 'ad_set', 'ad'] as const) {
        await db(business).adMetricsDaily.createMany({
          data: rows.flatMap((c, i) =>
            Array.from({ length: 90 }, (_, d) => ({
              ...metric(
                business,
                INDIA,
                day(first, d),
                { spend: 1000 + i, impressions: 100, reach: 90, clicks: 2, leads: 1 },
                { level: 'campaign', metaObjectId: c.meta, campaignId: c.id },
              ),
              level,
            })),
          ),
        });
      }
    }
    const period = { from: day(first, 45), to: day(first, 89) };
    expect(period.to).toBe('2027-01-14');
    await dashboard(b, period);
    const started = performance.now();
    const [part] = (await dashboard(b, period)).currencies;
    const took = performance.now() - started;
    // 45 days × (50 × 1,000 + 0 + 1 + … + 49).
    expect(part?.totals).toMatchObject({ spent: inr(45 * 51_225), leads: 45 * 50 });
    expect(part?.previous.spent).toEqual(inr(45 * 51_225));
    expect(part?.campaigns).toHaveLength(50);
    expect(part?.byDay).toHaveLength(45);
    // Usually well under 200 ms; generous, for a busy machine.
    expect(took).toBeLessThan(3000);
  });
});

describe('explain', () => {
  const ANSWER = {
    explanation:
      'Your cost per lead is ₹85.01. It fell because more people who saw the ad signed up.',
    next_steps: ['Keep "Check-up" running.', 'Try a second image.'],
  };
  let b: Business;
  let c: Row;
  const ask = (more: object = {}, as = b.editor, on = b) =>
    on.call('post', '/meta/dashboard/explain', { metric: 'costPerLead', ...WEEK, ...more }, as);
  async function answered(more: object = {}): Promise<MetaMetricExplanation> {
    const res = await ask(more);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return metaMetricExplanationSchema.parse(res.body);
  }
  const used = async () =>
    (await db(b).aiUsage.findMany({ where: { task: 'meta.dashboard_explain' } })).length;
  beforeEach(async () => {
    b = await newBusiness();
    c = await campaign(b, 'Check-up');
    await numbers(b, c, '2027-01-05', { spend: 40_000, impressions: 900, reach: 800, leads: 2 });
    await numbers(b, c, '2027-01-10', { spend: 51_006, impressions: 950, reach: 800, leads: 6 });
  });

  it('plain words and suggestions from our numbers only, and nothing about a person', async () => {
    await db(b).contact.create({
      data: {
        businessId: b.id,
        name: 'Asha Kumar',
        phone: '+919840012345',
        source: 'ad_lead',
        createdByType: 'system',
      },
    });
    h.aiProvider.answerJson(ANSWER);
    expect(await answered()).toEqual({
      metric: 'costPerLead',
      period: WEEK,
      previousPeriod: { from: '2027-01-01', to: '2027-01-07' },
      currency: 'INR',
      explanation: ANSWER.explanation,
      nextSteps: ANSWER.next_steps,
      explainedAt: NOW.toISOString(),
      cached: false,
      credits: 10,
    });
    const [call] = h.aiProvider.calls;
    expect(call?.input).toContain('cost per lead: ₹85.01 (before: ₹200, down 57.5 %)');
    expect(call?.input).toContain('Campaign "Check-up"');
    expect(call?.input).not.toMatch(/Asha|98400|Ads INR|Draft Co/);
    // Suggestions only: nothing was changed or queued.
    expect(await db(b).approval.count()).toBe(0);
    expect(await db(b).campaign.findFirst({ where: { id: c.id } })).toMatchObject({
      status: 'active',
      budgetMinor: 50_000n,
    });
  });

  it('the same question is free for 24 hours, for everyone in the business; then it is asked again', async () => {
    h.aiProvider.answerJson(ANSWER, ANSWER, ANSWER);
    const first = await answered();
    h.clock.now = new Date(NOW.getTime() + 24 * 3_600_000 - 1);
    const again = metaMetricExplanationSchema.parse((await ask({}, b.owner)).body);
    expect(again).toEqual({ ...first, cached: true, credits: 0 });
    expect(await used()).toBe(1);
    // Another number is another question.
    expect((await answered({ metric: 'leads' })).cached).toBe(false);
    h.clock.now = new Date(NOW.getTime() + 24 * 3_600_000);
    expect(await answered()).toMatchObject({ cached: false, credits: 10 });
    expect(await used()).toBe(3);
    // The new answer took the old one's place.
    expect(await db(b).metaMetricExplanation.count()).toBe(2);
  });

  it('pressed twice at once: paid for once', async () => {
    h.aiProvider.answerJson(ANSWER, ANSWER);
    const both = await Promise.all([answered(), answered()]);
    expect(both.map((one) => one.credits).sort()).toEqual([0, 10]);
    expect(await used()).toBe(1);
  });

  it('another business has its own answers', async () => {
    h.aiProvider.answerJson(ANSWER, { ...ANSWER, next_steps: [] });
    await answered();
    const other = await newBusiness();
    const theirs = await campaign(other, 'Check-up');
    await numbers(other, theirs, '2027-01-10', { spend: 51_006, impressions: 9, leads: 6 });
    const res = await ask({}, other.editor, other);
    expect(res.body).toMatchObject({ cached: false, nextSteps: [] });
    expectError(await ask({}, other.owner), 404, 'NOT_FOUND');
  });

  it('two currencies: says which one is needed', async () => {
    const dollars = await campaign(b, 'Tourists', { account: NEW_YORK });
    await numbers(b, dollars, '2027-01-02', { spend: 5_000, impressions: 500, leads: 3 });
    const res = await ask();
    expectError(res, 400, 'VALIDATION_ERROR');
    expect(res.body).toMatchObject({
      error: { details: { issues: [{ path: 'currency', code: 'currency_required' }] } },
    });
    h.aiProvider.answerJson({ explanation: 'No dollars were spent.', next_steps: [] });
    expect((await answered({ currency: 'USD' })).currency).toBe('USD');
    expect(h.aiProvider.calls[0]?.input).not.toContain('Check-up');
  });

  it('nothing to explain, a Viewer, bad input: refused before the AI is asked', async () => {
    const early = { from: '2026-01-01', to: '2026-01-02' };
    expectError(await ask(early), 409, 'CONFLICT', 'no_numbers');
    expectError(await ask({ currency: 'EUR' }), 409, 'CONFLICT', 'no_numbers');
    expectError(await ask({}, b.viewer), 403, 'FORBIDDEN');
    expectError(await ask({ metric: 'mood' }), 400, 'VALIDATION_ERROR');
    expectError(await ask({ to: '2027-01-01' }), 400, 'VALIDATION_ERROR');
    expect(h.aiProvider.calls).toEqual([]);
  });

  it('AI down, or an answer with a number we never gave: a plain message, nothing kept', async () => {
    h.aiProvider.failWith('unavailable');
    const res = await ask();
    expectError(res, 503, 'SERVICE_UNAVAILABLE', 'ai_unavailable');
    expect((res.body as { error: { message: string } }).error.message).toBe(
      'AI is not available right now. Try again, or compare the numbers of your campaigns yourself.',
    );
    h.aiProvider.reset();
    const invented = { ...ANSWER, next_steps: ['Raise the budget by 37 %.'] };
    h.aiProvider.answerJson(invented, invented);
    expectError(await ask(), 503, 'SERVICE_UNAVAILABLE', 'ai_answer_unusable');
    expect(await db(b).metaMetricExplanation.count()).toBe(0);
    // The dashboard never needs AI.
    expect((await dashboard(b)).currencies).toHaveLength(1);
  });
});
