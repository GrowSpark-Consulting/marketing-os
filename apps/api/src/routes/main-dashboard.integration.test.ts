/**
 * The main dashboard (V1 plan 3.5, 3.6; Week 8; D45, D46) on the real database, against a small business whose numbers were
 * worked out by hand. How the daily numbers are made: packages/db metrics-rollup.integration.test.ts; how modules report
 * theirs: packages/gateway metrics-rollups.integration.test.ts. Speed: contacts.perf.integration.test.ts.
 */
import {
  dashboardActionsSchema,
  dashboardExplanationSchema,
  dashboardSummarySchema,
  mainDashboardSchema,
  type DashboardActions,
  type MainDashboard,
} from '@marketing-os/contracts';
import { monthlySpendLimitSetting, SMART_STEPS_SETTING } from '@marketing-os/gateway';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectError } from '../test/accounts-harness.js';
import { createCampaignHarness, inr, type Business } from '../test/campaign-harness.js';
import { dashboardFixture, NEW_YORK } from '../test/dashboard-fixture.js';

const { h, newBusiness, connected, setCap } = createCampaignHarness();
afterAll(() => h.close());
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** 14 January 2027, 17:30 in India. */
const NOW = new Date('2027-01-14T12:00:00.000Z');
const WEEK = { from: '2027-01-08', to: '2027-01-14' };
beforeEach(() => {
  h.clock.now = NOW;
});
const usd = (amountMinor: number) => ({ amountMinor, currency: 'USD' });
const fixtureOf = (b: Business) => dashboardFixture(b.id, h.database.forBusiness(b.id));

async function read(b: Business, query: Record<string, string> = WEEK): Promise<MainDashboard> {
  const res = await b.call(
    'get',
    `/dashboard?${new URLSearchParams(query).toString()}`,
    undefined,
    b.viewer,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return mainDashboardSchema.parse(res.body);
}
async function actions(b: Business, as = b.owner): Promise<DashboardActions> {
  const res = await b.call('get', '/dashboard/actions', undefined, as);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return dashboardActionsSchema.parse(res.body);
}

describe('a business with ads in two currencies', () => {
  let b: Business;
  let checkup: string;
  let tourists: string;
  beforeAll(async () => {
    h.clock.now = NOW;
    b = await newBusiness();
    const { campaign, person } = fixtureOf(b);
    const [a, t] = [await campaign('Check-up'), await campaign('Tourists', NEW_YORK)];
    [checkup, tourists] = [a.id, t.id];
    await a.day('2026-12-31', { spend: 999, reach: 999, clicks: 999, leads: 9 }); // before both
    await a.day('2027-01-05', { spend: 20_000, reach: 1000, clicks: 40, leads: 2 });
    await a.day('2027-01-08', { spend: 30_000, reach: 1600, clicks: 40, leads: 4 });
    await a.day('2027-01-14', { spend: 6_000, reach: 400, clicks: 10, leads: 1 }, NOW);
    await t.day('2027-01-10', { spend: 5_000, reach: 500, clicks: 9, leads: 2 });

    // Ten past midnight in India is still the day before in UTC, and it is the first day of the week here.
    const priya = await person([
      ['meta_lead_ad', '2027-01-08T00:10', a.id],
      ['website_form', '2027-01-10T10:00'],
    ]);
    await priya.contacted('2027-01-09T09:00');
    await priya.bought('2027-01-12T09:00', [200_000, 'INR']);
    await (
      await person([['meta_lead_ad', '2027-01-10T12:00', t.id]])
    ).bought('2027-01-14T10:00', [30_000, 'USD']);
    await person([['website_form', '2027-01-07T23:50']]); // the week before, by ten minutes
    await person([['manual', '2027-01-13T10:00']]);
    await person([['import', '2027-01-09T10:00']], { source: 'import' });
    await person([['meta_lead_ad', '2027-01-09T10:00', a.id]], { deletedAt: NOW });
    await (
      await person([['meta_lead_ad', '2027-01-03T10:00', a.id]])
    ).bought('2027-01-06T10:00', [100_000, 'INR']);
  });

  it('shows the headline per currency, against the week before', async () => {
    const view = await read(b);
    expect(view).toMatchObject({
      period: WEEK,
      previousPeriod: { from: '2027-01-01', to: '2027-01-07' },
      timezone: 'Asia/Kolkata',
      attribution: 'last',
      hasData: true,
    });
    expect(view.headline).toEqual({
      leads: { value: 4, previous: 2, change: 100 },
      customers: { value: 2, previous: 1, change: 100 },
      money: [
        {
          currency: 'INR',
          spend: { value: inr(36_000), previous: inr(20_000), change: 80 },
          costPerLead: { value: inr(7_200), previous: inr(10_000), change: -28 },
          revenue: { value: inr(200_000), previous: inr(100_000), change: 100 },
          // Priya's last touch was the website: no customer of these ads this week.
          costPerCustomer: { value: null, previous: inr(20_000), change: null },
        },
        {
          currency: 'USD',
          spend: { value: usd(5_000), previous: usd(0), change: null },
          costPerLead: { value: usd(2_500), previous: null, change: null },
          revenue: { value: usd(30_000), previous: usd(0), change: null },
          costPerCustomer: { value: usd(5_000), previous: null, change: null },
        },
      ],
    });
  });

  it('shows the funnel with what is measured today', async () => {
    const { funnel } = await read(b);
    expect(
      funnel.map(({ step, label, value, previous, change, ofPrevious }) => [
        step,
        label,
        value,
        previous,
        change,
        ofPrevious,
      ]),
    ).toEqual([
      ['reached', 'People reached', 2500, 1000, 150, null],
      ['engaged', 'Visited or engaged', 59, 40, 47.5, 2.4],
      ['leads', 'Leads', 4, 2, 100, 6.8],
      ['replies', 'Contacted', 2, 1, 100, 50],
      ['customers', 'Customers won', 2, 1, 100, 100],
    ]);
  });

  it('gives the credit to the last touch, or to the first one', async () => {
    const last = await read(b);
    const row = (label: string, view: MainDashboard) =>
      view.leadFunnel.bySource.find((r) => r.label === label);
    const ads = 'Facebook and Instagram ads';
    expect(last.leadFunnel.bySource.map((r) => r.source)).toEqual([
      'meta_lead_ad',
      'website_form',
      'manual',
    ]);
    expect(row(ads, last)).toEqual({
      source: 'meta_lead_ad',
      label: ads,
      leads: 2,
      contacted: 2,
      customers: 1,
      revenue: [usd(30_000)],
      contactedRate: 100,
      customerRate: 50,
    });
    expect(row('Website form', last)).toMatchObject({
      leads: 1,
      contacted: 0,
      customers: 1,
      revenue: [inr(200_000)],
      customerRate: 100,
    });
    expect(last.leadFunnel).toMatchObject({
      moreCampaigns: 0,
      byCampaign: [
        { campaignId: tourists, leads: 1, customers: 1, revenue: [usd(30_000)], spend: usd(5_000) },
        {
          campaignId: checkup,
          leads: 1,
          contacted: 1,
          customers: 0,
          revenue: [],
          spend: inr(36_000),
        },
      ],
    });

    const first = await read(b, { ...WEEK, attribution: 'first' });
    expect(row(ads, first)).toMatchObject({ customers: 2, revenue: [inr(200_000), usd(30_000)] });
    expect(row('Website form', first)).toMatchObject({ customers: 0, revenue: [] });
    expect(first.headline.money[0]?.costPerCustomer.value).toEqual(inr(36_000));
    // The same customers and the same money, never both added up.
    expect(first.headline.customers).toEqual(last.headline.customers);
    expect(first.headline.money.map((m) => m.revenue)).toEqual(
      last.headline.money.map((m) => m.revenue),
    );
  });

  it('shows the leads over time, by source and by campaign', async () => {
    const { leadsOverTime } = await read(b);
    expect(leadsOverTime.unit).toBe('day');
    expect(leadsOverTime.buckets).toHaveLength(7);
    expect(leadsOverTime.series.map((s) => [s.key, s.kind, s.label, s.values])).toEqual([
      ['meta_lead_ad', 'source', 'Facebook and Instagram ads', [1, 0, 1, 0, 0, 0, 0]],
      ['website_form', 'source', 'Website form', [0, 0, 1, 0, 0, 0, 0]],
      ['manual', 'source', 'Added by hand', [0, 0, 0, 0, 0, 1, 0]],
      [`campaign:${checkup}`, 'campaign', 'Check-up', [1, 0, 0, 0, 0, 0, 0]],
      [`campaign:${tourists}`, 'campaign', 'Tourists', [0, 0, 1, 0, 0, 0, 0]],
    ]);

    const weeks = await read(b, { from: '2026-12-01', to: '2027-01-14' });
    expect(weeks.leadsOverTime.unit).toBe('week');
    // Tuesday to Sunday, whole weeks from Monday, and what there is of this one.
    expect(weeks.leadsOverTime.buckets.map((x) => x.from)).toEqual([
      '2026-12-01',
      '2026-12-07',
      '2026-12-14',
      '2026-12-21',
      '2026-12-28',
      '2027-01-04',
      '2027-01-11',
    ]);
    expect(weeks.leadsOverTime.buckets.at(-1)).toEqual({ from: '2027-01-11', to: '2027-01-14' });
    expect(weeks.leadsOverTime.series[0]?.values).toEqual([0, 0, 0, 0, 1, 2, 0]);

    const months = await read(b, { from: '2026-02-10', to: '2027-01-14' });
    expect(months.leadsOverTime.unit).toBe('month');
    expect(months.leadsOverTime.buckets).toHaveLength(12);
    expect(months.leadsOverTime.buckets[0]).toEqual({ from: '2026-02-10', to: '2026-02-28' });
    expect(months.leadsOverTime.series[0]?.values.at(-1)).toBe(3);
  });

  it('shows Meta Ads with its best and worst campaign and the month against its limit', async () => {
    await h.database.forBusiness(b.id).businessSetting.create({
      data: { businessId: b.id, key: monthlySpendLimitSetting('501'), value: inr(100_000) },
    });
    const { metaAds } = await read(b);
    expect(metaAds).toEqual({
      status: 'ready',
      link: `/b/${b.id}/ads/dashboard`,
      syncedAt: NOW.toISOString(),
      currencies: [
        {
          currency: 'INR',
          spend: { value: inr(36_000), previous: inr(20_000), change: 80 },
          leads: { value: 5, previous: 2, change: 150 },
          costPerLead: { value: inr(7_200), previous: inr(10_000), change: -28 },
          best: { campaignId: checkup, name: 'Check-up', leads: 5, costPerLead: inr(7_200) },
          worst: null,
        },
        {
          currency: 'USD',
          spend: { value: usd(5_000), previous: usd(0), change: null },
          leads: { value: 2, previous: 0, change: null },
          costPerLead: { value: usd(2_500), previous: null, change: null },
          best: null,
          worst: null,
        },
      ],
      budgets: [
        { adAccountName: 'Ads INR', spent: inr(56_000), limit: inr(100_000), percentUsed: 56 },
        { adAccountName: 'Ads USD', spent: usd(5_000), limit: null, percentUsed: null },
      ],
    });
  });

  it('counts days where the business is, also after it moves', async () => {
    const move = (timezone: string) => b.call('patch', '', { timezone }, b.owner);
    expect((await move('America/New_York')).status).toBe(200);
    // In New York Priya enquired on the 7th, at 13:40.
    const { headline, timezone, leadsOverTime } = await read(b);
    expect(timezone).toBe('America/New_York');
    expect(headline.leads).toEqual({ value: 3, previous: 3, change: 0 });
    expect(leadsOverTime.series.find((s) => s.key === 'meta_lead_ad')?.values).toEqual([
      0, 0, 1, 0, 0, 0, 0,
    ]);
    expect((await move('Asia/Kolkata')).status).toBe(200);
    expect((await read(b)).headline.leads.value).toBe(4);
  });

  it('shows the last 30 days without a period, and refuses one it cannot use', async () => {
    const view = await read(b, {});
    expect(view.period).toEqual({ from: '2026-12-16', to: '2027-01-14' });
    expect(view.previousPeriod).toEqual({ from: '2026-11-16', to: '2026-12-15' });
    for (const query of [
      'from=2027-01-01',
      'from=2027-01-10&to=2027-01-01',
      'from=2025-01-01&to=2027-01-01',
      'from=2027-02-30&to=2027-03-01',
      'attribution=both',
      'currency=INR',
    ]) {
      expectError(await b.call('get', `/dashboard?${query}`), 400, 'VALIDATION_ERROR');
    }
  });

  it('is nobody else’s', async () => {
    const other = await newBusiness();
    expect((await read(other)).headline.leads.value).toBe(0);
    for (const path of ['/dashboard', '/dashboard/actions']) {
      expectError(await b.call('get', path, undefined, other.owner), 404, 'NOT_FOUND');
    }
  });

  it('gives the older summary the real ad spend of this month', async () => {
    const summary = dashboardSummarySchema.parse((await b.call('get', '/dashboard/summary')).body);
    expect(summary.metrics.adSpendThisMonth).toEqual(inr(56_000));
    expect(summary.nextSteps.find((s) => s.id === 'create_first_campaign')?.done).toBe(true);
  });
});

describe('a new business', () => {
  it('has no data, no measured first steps, and is told what to set up', async () => {
    const b = await newBusiness();
    const view = await read(b);
    expect(view.hasData).toBe(false);
    expect(view.headline.money).toEqual([
      {
        currency: 'INR',
        spend: { value: inr(0), previous: inr(0), change: null },
        costPerLead: { value: null, previous: null, change: null },
        revenue: { value: inr(0), previous: inr(0), change: null },
        costPerCustomer: { value: null, previous: null, change: null },
      },
    ]);
    expect(view.funnel.map((s) => s.value)).toEqual([null, null, 0, 0, 0]);
    expect(view.metaAds).toMatchObject({
      status: 'not_connected',
      link: `/b/${b.id}/settings/connections`,
      currencies: [],
      budgets: [],
    });
    expect(view.modules.map((m) => [m.module, m.status, m.nextStep !== null])).toEqual([
      ['website', 'not_set_up', true],
      ['messaging', 'not_set_up', true],
      ['social', 'not_set_up', true],
    ]);
    expect(view.leadsOverTime.series).toEqual([]);
  });
});

describe('numbers from the modules', () => {
  it('fill their block and their steps of the funnel', async () => {
    const b = await newBusiness();
    const { reported, person } = fixtureOf(b);
    await (await person([['whatsapp', '2027-01-09T10:00']])).contacted('2027-01-09T11:00');
    await reported('website', '2027-01-07', 'visitors', 50);
    await reported('website', '2027-01-08', 'visitors', 70);
    await reported('website', '2027-01-14', 'visitors', 30);
    await reported('social', '2027-01-09', 'reach', 900);
    await reported('social', '2027-01-09', 'engagements', 20);
    await reported('social', '2027-01-02', 'followers', 400);
    await reported('social', '2027-01-12', 'followers', 420);
    await reported('messaging', '2027-01-09', 'replies', 7);
    await reported('messaging', '2027-01-09', 'spend', 1_500, 'INR');
    await reported('messaging', '2027-01-09', 'spend', 20, 'USD');

    const { funnel, modules, headline } = await read(b);
    expect(funnel.map((s) => [s.label, s.value, s.previous])).toEqual([
      ['People reached', 900, 0],
      ['Visited or engaged', 120, 50],
      ['Leads', 1, 0],
      ['Replies', 7, 0],
      ['Customers won', 0, 0],
    ]);
    const plain = (module: string) =>
      modules
        .find((m) => m.module === module)
        ?.metrics.map((m) => [m.key, m.count?.value ?? m.money?.value, m.count?.previous]);
    expect(plain('website')).toEqual([['visitors', 100, 50]]);
    // Followers are as of the last day, not added up.
    expect(plain('social')).toEqual([
      ['reach', 900, 0],
      ['engagements', 20, 0],
      ['followers', 420, 400],
    ]);
    expect(plain('messaging')).toEqual([
      ['replies', 7, 0],
      ['spend', inr(1_500), undefined],
      ['spend', usd(20), undefined],
    ]);
    // Messages are not in the total spend (docs/metrics.md).
    expect(headline.money.map((m) => m.spend.value)).toEqual([inr(0)]);
  });
});

describe('what to do today', () => {
  it('lists approvals, my unread alerts without the approvals, activity and credits', async () => {
    const b = await newBusiness();
    const db = h.database.forBusiness(b.id);
    const membership = await db.membership.findFirstOrThrow({ where: { role: 'owner' } });
    const asked = await b.call('post', '/actions', {
      type: 'test.broadcast',
      input: { recipients: 1 },
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    await db.notification.createMany({
      data: ['lead.new', 'approval.requested', 'ads.monthly_limit_near'].map((type) => ({
        businessId: b.id,
        membershipId: membership.id,
        type,
        title: type,
        body: 'x',
      })),
    });
    const view = await actions(b);
    expect(view.alerts.map((a) => a.type)).toEqual(['ads.monthly_limit_near', 'lead.new']);
    expect(view.approvals.pending).toBe(1);
    const [item] = view.approvals.items;
    expect(item?.title).not.toBe('');
    expect(item?.link).toBe(`/b/${b.id}/approvals?approvalId=${item?.id ?? ''}`);
    expect(view.activity[0]).toMatchObject({ action: 'approval.requested' });
    expect(view.ai).toMatchObject({ creditsUsed: 0, level: 'ok', paused: false });
    // Another member has their own alerts.
    expect((await actions(b, b.viewer)).alerts).toEqual([]);
  });
});

describe('next steps', () => {
  const kinds = async (b: Business) => (await actions(b)).nextSteps.map((s) => s.kind);

  it('has none for a business with nothing to do', async () => {
    expect((await actions(await newBusiness())).nextSteps).toEqual([]);
  });

  it('tells about leads nobody answered, and stops when somebody did', async () => {
    const b = await newBusiness();
    const { person } = fixtureOf(b);
    // Now is the 14th, 17:30.
    const waiting = await person([['website_form', '2027-01-13T17:29']]);
    await person([['website_form', '2027-01-13T17:31']]); // not 24 hours yet
    await person([['website_form', '2026-12-01T10:00']]); // long ago
    await person([['import', '2027-01-10T10:00']], { source: 'import' });
    await person([['manual', '2027-01-10T10:00']], { deletedAt: NOW });
    expect((await actions(b)).nextSteps).toEqual([
      {
        kind: 'leads_waiting',
        title: '1 lead is still New after more than 24 hours',
        detail: 'Call or message them today, then change their status to Contacted.',
        link: `/b/${b.id}/contacts/${waiting.id}`,
        linkLabel: 'Open the lead',
        permission: 'drafts.write',
      },
    ]);
    const second = await person([['meta_lead_ad', '2027-01-11T10:00']]);
    expect((await actions(b)).nextSteps[0]).toMatchObject({
      title: '2 leads are still New after more than 24 hours',
      link: `/b/${b.id}/contacts?leadStatus=new`,
    });
    await waiting.contacted('2027-01-14T10:00');
    await second.contacted('2027-01-14T10:00');
    expect(await kinds(b)).toEqual([]);
  });

  it('tells when leads got more expensive, but not from a handful of leads', async () => {
    const b = await newBusiness();
    const { campaign } = fixtureOf(b);
    const [a, few] = [await campaign('Check-up'), await campaign('Tourists', NEW_YORK)];
    // The last 7 full days are the 7th to the 13th.
    await a.day('2027-01-06', { spend: 50_000, leads: 5 });
    await a.day('2027-01-13', { spend: 70_000, leads: 5 });
    await a.day('2027-01-14', { spend: 900_000, leads: 1 }); // today is not over
    await few.day('2027-01-06', { spend: 100, leads: 4 });
    await few.day('2027-01-13', { spend: 9_000, leads: 5 });
    expect((await actions(b)).nextSteps).toMatchObject([
      {
        kind: 'cost_per_lead_up',
        title: 'Cost per lead is up 40% this week',
        detail: 'A lead cost ₹140 in the last 7 days and ₹100 the week before.',
        link: `/b/${b.id}/ads/dashboard`,
      },
    ]);
    // The threshold is a setting.
    await h.database.forBusiness(b.id).businessSetting.create({
      data: {
        businessId: b.id,
        key: SMART_STEPS_SETTING,
        value: { leadWaitingHours: 24, costPerLeadUpPercent: 41, costPerLeadMinLeads: 5 },
      },
    });
    expect(await kinds(b)).toEqual([]);
  });

  it('tells about ad accounts without a limit, campaigns that stopped and a lost connection', async () => {
    const b = await connected();
    const db = h.database.forBusiness(b.id);
    await db.connectedAsset.updateMany({
      where: { kind: 'ad_account', selected: true },
      data: { spendCapMinor: null },
    });
    expect(await kinds(b)).toEqual(['no_monthly_limit', 'no_meta_spending_limit']);
    await setCap(b, 5_000_000);
    await db.connectedAsset.updateMany({
      where: { kind: 'ad_account', selected: true },
      data: { spendCapMinor: 9_000_000n },
    });
    expect(await kinds(b)).toEqual([]);

    const { campaign, person } = fixtureOf(b);
    const failed = await campaign('Whitening', undefined, { status: 'failed' });
    await (await person([['manual', '2027-01-10T10:00']])).bought('2027-01-11T10:00');
    expect((await actions(b)).nextSteps).toMatchObject([
      {
        kind: 'ads_need_attention',
        title: '“Whitening” needs your attention',
        link: `/b/${b.id}/ads/campaigns/${failed.id}`,
      },
      { kind: 'customers_without_value', title: 'Add what 1 new customer paid' },
    ]);
    await db.connectedAccount.updateMany({ data: { status: 'needs_reconnect' } });
    expect((await kinds(b))[0]).toBe('reconnect_facebook');
  });
});

describe('explain', () => {
  const ANSWER = {
    explanation: 'You had 4 leads, up from 2. One more came from your website form.',
    next_steps: ['Call the lead you added by hand.'],
  };
  let b: Business;
  beforeEach(async () => {
    h.aiProvider.reset();
    b = await newBusiness();
    const { campaign, person } = fixtureOf(b);
    const a = await campaign('Check-up');
    await a.day('2027-01-05', { spend: 20_000, reach: 1000, clicks: 40, leads: 2 });
    await a.day('2027-01-08', { spend: 30_000, reach: 1600, clicks: 40, leads: 4 });
    const more = { name: 'Asha Kumar', email: 'asha@example.com', city: 'Madurai' };
    await (
      await person([['meta_lead_ad', '2027-01-08T10:00', a.id]], more)
    ).bought('2027-01-09T10:00', [150_000, 'INR']);
    await person([['meta_lead_ad', '2027-01-05T10:00', a.id]]);
    await person([['website_form', '2027-01-06T10:00']]);
    for (const day of ['09', '10', '11']) await person([['website_form', `2027-01-${day}T10:00`]]);
  });
  const ask = (more: object = {}, as = b.editor) =>
    b.call('post', '/dashboard/explain', { metric: 'leads', ...WEEK, ...more }, as);
  const answered = async (more: object = {}) => {
    const res = await ask(more);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return dashboardExplanationSchema.parse(res.body);
  };
  const tasks = async () =>
    (await h.database.forBusiness(b.id).aiUsage.findMany()).map((row) => row.task);

  it('explains from the dashboard’s own numbers, and names no person', async () => {
    h.aiProvider.answerJson(ANSWER);
    expect(await answered()).toEqual({
      metric: 'leads',
      period: WEEK,
      previousPeriod: { from: '2027-01-01', to: '2027-01-07' },
      currency: 'INR',
      attribution: 'last',
      explanation: ANSWER.explanation,
      nextSteps: ANSWER.next_steps,
      explainedAt: NOW.toISOString(),
      cached: false,
      credits: 10,
    });
    const input = h.aiProvider.calls[0]?.input ?? '';
    expect(input).toContain('Leads: 4 (before: 2, up 100 %)');
    expect(input).toContain('Website form: leads: 3 (before: 1)');
    expect(input).toContain('Campaign "Check-up": leads: 1 (before: 1)');
    expect(input).toContain('Total spend: ₹300 (before: ₹200, up 50 %)');
    expect(input).not.toMatch(/Asha|asha@|Madurai|\+91|Draft Co/);
    expect(await tasks()).toEqual(['dashboard.explain']);
  });

  it('is free for 24 hours; another number, attribution or period is another question', async () => {
    h.aiProvider.answerJson(ANSWER, ANSWER, ANSWER, ANSWER);
    const first = await answered();
    expect(dashboardExplanationSchema.parse((await ask({}, b.owner)).body)).toEqual({
      ...first,
      cached: true,
      credits: 0,
    });
    expect((await answered({ metric: 'costPerCustomer' })).cached).toBe(false);
    expect((await answered({ metric: 'costPerCustomer', attribution: 'first' })).cached).toBe(
      false,
    );
    h.clock.now = new Date(NOW.getTime() + 24 * 3_600_000);
    expect((await answered()).cached).toBe(false);
    expect(await tasks()).toHaveLength(4);
  });

  it('is refused before the AI is asked: nothing to explain, a Viewer, bad input, another business', async () => {
    const early = { from: '2026-01-01', to: '2026-01-02' };
    expectError(await ask(early), 409, 'CONFLICT', 'no_numbers');
    expectError(await ask({ metric: 'spend', currency: 'USD' }), 409, 'CONFLICT', 'no_numbers');
    expectError(await ask({}, b.viewer), 403, 'FORBIDDEN');
    expectError(await ask({ metric: 'mood' }), 400, 'VALIDATION_ERROR');
    expectError(await ask({ to: undefined }), 400, 'VALIDATION_ERROR');
    expectError(await ask({}, (await newBusiness()).owner), 404, 'NOT_FOUND');
    expect(h.aiProvider.calls).toEqual([]);
  });

  it('says so when AI is down or invents a number, and keeps nothing', async () => {
    h.aiProvider.failWith('unavailable');
    expectError(await ask(), 503, 'SERVICE_UNAVAILABLE', 'ai_unavailable');
    h.aiProvider.reset();
    const invented = { ...ANSWER, explanation: 'You had 987 leads.' };
    h.aiProvider.answerJson(invented, invented);
    expectError(await ask(), 503, 'SERVICE_UNAVAILABLE', 'ai_answer_unusable');
    expect(await h.database.forBusiness(b.id).metaMetricExplanation.count()).toBe(0);
  });
});
