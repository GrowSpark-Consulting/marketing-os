/**
 * Campaigns after they are switched on (Week 3 plan day 20; D30): pause, resume, budget, pause all, the
 * status and insights syncs and the monthly limit. The real app and jobs on the real database; Meta's
 * answers are recorded, never live. Publishing itself: campaign-publish.integration.test.ts.
 */
import { randomInt } from 'node:crypto';
import {
  adSpendLimitSchema,
  campaignListSchema,
  campaignSchema,
  notificationListSchema,
  pauseAllCampaignsResponseSchema,
  type Campaign,
} from '@marketing-os/contracts';
import { fixture, type Recorded } from '@marketing-os/connector-meta/testing';
import { getContext, runWithContext } from '@marketing-os/core';
import {
  APPROVAL_LIMITS_SETTING,
  createCampaigns,
  ensureCampaignSync,
  META_PUBLISH_FLAG,
  metaBusinessEraser,
  monthlySpendLimitSetting,
  NO_LEADS_ALERT_SETTING,
} from '@marketing-os/gateway';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectError, type TestUser } from '../test/accounts-harness.js';
import {
  ACCOUNT,
  CAMPAIGN,
  CHENNAI,
  createCampaignHarness,
  inr,
  TARGETING,
  type Business,
  type Routes,
} from '../test/campaign-harness.js';

const { h, meta, newBusiness, connected, newDraft, save, setCap, activity, image, leadForm } =
  createCampaignHarness();
afterAll(() => h.close());
vi.setConfig({ testTimeout: 60_000 });

const OTHER_ACCOUNT = '1001001002';
/** 14 January 2027, 11:30 in India: the middle of a month, so "this month" has days before and after. */
const NOW = new Date('2027-01-14T06:00:00.000Z');
const TODAY = '2027-01-14';
const LIMIT = 10_000_000;

let b: Awaited<ReturnType<typeof connected>>;
let other: Business;
let formId: string;
let imageId: string;
/** What Meta answers from here on; a test changes it with `answer`. */
let META: Routes = {};
const answer = (routes: Routes) => {
  META = { ...META, ...routes };
  meta.setRoutes(META);
};
const down = fixture('error-server');
const refused = fixture('error-invalid-parameter');
const page = (data: object[]): Recorded => ({ status: 200, body: { data, paging: {} } });
const db = () => h.database.forBusiness(b.id);

async function flag(enabled: boolean): Promise<void> {
  const where = { key: META_PUBLISH_FLAG };
  const { count } = await db().featureFlag.updateMany({ where, data: { enabled } });
  if (count === 0) {
    await db().featureFlag.create({ data: { businessId: b.id, ...where, enabled } });
  }
}
async function cap(amountMinor: number, account = ACCOUNT): Promise<void> {
  const key = monthlySpendLimitSetting(account);
  const value = { amountMinor, currency: 'INR' };
  await db().businessSetting.upsert({
    where: { businessId_key: { businessId: b.id, key } },
    create: { businessId: b.id, key, value },
    update: { value },
  });
}
const asSystem = <T>(work: () => Promise<T>) =>
  runWithContext(
    { requestId: 'sync-test', actorType: 'system', database: h.database, businessId: b.id },
    work,
  );
const clearQueue = () =>
  db().outboxEvent.updateMany({ where: { sentAt: null }, data: { sentAt: new Date() } });

beforeAll(async () => {
  b = await connected();
  other = await newBusiness();
  await setCap(b, LIMIT);
  formId = await leadForm(b);
  imageId = await image(b);
}, 60_000);
beforeEach(async () => {
  h.clock.now = NOW;
  meta.publishing.platformEnabled = true;
  meta.publishing.aiPaused = false;
  // What an earlier test left running, spent or queued is not this test's.
  await db().campaign.updateMany({ data: { status: 'ended', endedAt: new Date('2026-01-01') } });
  await db().campaign.updateMany({
    data: { metaState: 'paused', changeKind: null, changeStatus: null },
  });
  await db().campaignDraft.updateMany({
    where: { status: 'submitted' },
    data: { deletedAt: new Date() },
  });
  await db().adMetricsDaily.deleteMany({});
  await clearQueue();
  await flag(true);
  await cap(LIMIT);
  META = {
    ...TARGETING,
    [`act_${ACCOUNT}`]: fixture('ad-account-active'),
    [`act_${ACCOUNT}/insights`]: page([]),
    [`act_${ACCOUNT}/campaigns`]: page([]),
    [`act_${ACCOUNT}/adsets`]: page([]),
    [`act_${ACCOUNT}/ads`]: page([]),
  };
  meta.setRoutes(META);
});

interface Live {
  id: string;
  meta: string;
  adSet: string;
  ad: string;
}
/** A campaign as a finished publish leaves it, with a draft that passes the checklist when `full`. */
async function live(
  more: Record<string, unknown> = {},
  { full = false, state = 'active' }: { full?: boolean; state?: 'active' | 'paused' } = {},
): Promise<Live> {
  const draft = await newDraft(b);
  if (full) {
    await save(b, draft, 'campaign', CAMPAIGN);
    await save(b, draft, 'ad_set', { locations: [CHENNAI], budget: inr(50_000) });
    await save(b, draft, 'ad', {
      format: 'single_image',
      cards: [{ mediaId: imageId }],
      primaryText: 'Book your free dental check-up this week.',
      headline: 'Free dental check-up',
      callToAction: 'sign_up',
    });
    await save(b, draft, 'lead_collection', { method: 'instant_form', leadFormId: formId });
  }
  await db().campaignDraft.update({ where: { id: draft.id }, data: { status: 'submitted' } });
  const ids = ['1', '2', '3'].map((n) => `12021${n}${String(randomInt(1e11, 9e11))}`);
  const [metaId = '', adSetId = '', adId = ''] = ids;
  const row = await db().campaign.create({
    data: {
      businessId: b.id,
      draftId: draft.id,
      status: 'active',
      name: 'Free dental check-up',
      goal: 'leads',
      leadMethod: 'instant_form',
      adAccountExternalId: ACCOUNT,
      adAccountName: 'Sunrise ads',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      budgetMinor: 50_000n,
      budgetType: 'daily',
      budgetLevel: 'campaign',
      requestedByType: 'user',
      requestedByUserId: null,
      approvedAt: NOW,
      activatedAt: new Date('2027-01-10T06:00:00.000Z'),
      metaCampaignId: metaId,
      metaState: state,
      publishStep: 'activate',
      ...(state === 'paused' ? { status: 'paused', pausedAt: NOW, pausedReason: 'person' } : {}),
      ...more,
    },
  });
  const part = { businessId: b.id, campaignId: row.id, name: row.name };
  const adSet = await db().adSet.create({
    data: { ...part, metaAdSetId: adSetId, metaState: 'active' },
  });
  const creative = await db().adCreative.create({ data: part });
  await db().ad.create({
    data: {
      businessId: b.id,
      adSetId: adSet.id,
      creativeId: creative.id,
      name: row.name,
      metaAdId: adId,
      metaState: 'active',
    },
  });
  answer({
    ...Object.fromEntries(ids.map((id) => [`POST ${id}`, fixture('object-changed')])),
    [adId]: fixture('ad-in-review'),
  });
  await clearQueue();
  return { id: row.id, meta: metaId, adSet: adSetId, ad: adId };
}

const act = (c: { id: string }, action: string, as: TestUser = b.editor) =>
  b.call('post', `/campaigns/${c.id}/${action}`, undefined, as);
const setBudget = (c: { id: string }, amountMinor: number, as: TestUser = b.editor) =>
  b.call('put', `/campaigns/${c.id}/budget`, { budget: inr(amountMinor) }, as);
async function get(c: { id: string }, query = ''): Promise<Campaign> {
  const res = await b.call('get', `/campaigns/${c.id}${query}`, undefined, b.viewer);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return campaignSchema.parse(res.body);
}
async function ok(res: Promise<{ status: number; body: unknown }>): Promise<Campaign> {
  const { status, body } = await res;
  expect(status, JSON.stringify(body)).toBe(202);
  return campaignSchema.parse(body);
}
const posts = () =>
  meta
    .requests()
    .filter((r) => r.method !== 'GET')
    .map((r) => [
      r.url.pathname.replace(/^\/v\d+\.\d+\//, ''),
      ...Object.entries(Object.fromEntries(r.form ?? []))
        .filter(([key]) => ['status', 'daily_budget', 'lifetime_budget'].includes(key))
        .map(([key, value]) => `${key}=${value}`),
    ]);
/** Notifications of the Owner, newest first. */
async function told(type: string, as: TestUser = b.owner) {
  const res = await b.call('get', '/notifications?limit=100', undefined, as);
  return notificationListSchema.parse(res.body).data.filter((n) => n.type === type);
}
const asAi = <T>(work: (service: ReturnType<typeof createCampaigns>) => Promise<T>) =>
  db()
    .membership.findFirst({ where: { role: 'owner' } })
    .then((member) =>
      runWithContext(
        {
          requestId: 'ai-test',
          actorType: 'ai',
          database: h.database,
          businessId: b.id,
          ...(member === null ? {} : { userId: member.userId }),
        },
        () =>
          work(
            createCampaigns({
              gateway: h.accounts.gateway,
              drafts: meta.campaignDrafts,
              connections: meta.connections,
              now: () => h.clock.now,
            }),
          ),
      ),
    );
const approve = (id: string | undefined) =>
  b.call('post', `/approvals/${id ?? ''}/approve`, {}, b.owner);

const KIND = {
  status: 'meta.campaign_status_sync',
  insights: 'meta.insights_sync',
  resync: 'meta.insights_resync',
  noLeads: 'meta.no_leads_check',
};
/** Runs one hidden sync task when it is due. Answers with the task afterwards. */
async function sync(which: keyof typeof KIND) {
  const kinds = Object.values(KIND);
  await clearQueue();
  await db().scheduledTask.deleteMany({ where: { kind: { in: kinds } } });
  await asSystem(() => getContext().db.$transaction((tx) => ensureCampaignSync(tx, h.clock.now)));
  const task = await db().scheduledTask.findFirst({ where: { kind: KIND[which] } });
  if (task === null) throw new Error('task missing');
  expect(task).toMatchObject({ hidden: true, status: 'scheduled' });
  await db().outboxEvent.updateMany({
    where: {
      sentAt: null,
      jobName: { in: kinds.filter((kind) => kind !== KIND[which]) },
    },
    data: { sentAt: new Date() },
  });
  h.clock.now = new Date(task.runAt.getTime() + 1000);
  await h.deliverEmails();
  return db().scheduledTask.findFirst({ where: { id: task.id } });
}

const NUMBERS = {
  impressions: '1000',
  reach: '800',
  clicks: '20',
  inline_link_clicks: '12',
  ctr: '2',
  cpm: '41.25',
  frequency: '1.25',
};
/** Numbers of one day at every level, and of the ad account. */
function insights(
  c: Live | null,
  spend: string,
  { leads = 0, day = TODAY, account = ACCOUNT, accountSpend = spend } = {},
): Routes {
  const row = (ids: object, spent = spend) => ({
    ...NUMBERS,
    ...ids,
    spend: spent,
    actions: [{ action_type: 'lead', value: String(leads) }],
    date_start: day,
    date_stop: day,
  });
  const at = (level: string) => `act_${account}/insights?level=${level}`;
  return {
    [at('account')]: page([row({ account_id: account }, accountSpend)]),
    ...(c === null
      ? {}
      : {
          [at('campaign')]: page([row({ campaign_id: c.meta })]),
          [at('adset')]: page([row({ campaign_id: c.meta, adset_id: c.adSet })]),
          [at('ad')]: page([row({ campaign_id: c.meta, adset_id: c.adSet, ad_id: c.ad })]),
        }),
  };
}
/** The campaign as Meta has it. */
function onMeta(c: Live, more: { campaign?: object; adSet?: object; ad?: object } = {}): Routes {
  const on = { status: 'ACTIVE', effective_status: 'ACTIVE' };
  return {
    [`act_${ACCOUNT}/campaigns`]: page([
      {
        id: c.meta,
        name: 'Free dental check-up [MOS-a1b2c3d4e5f6]',
        ...on,
        daily_budget: '50000',
        ...more.campaign,
      },
    ]),
    [`act_${ACCOUNT}/adsets`]: page([{ id: c.adSet, ...on, ...more.adSet }]),
    [`act_${ACCOUNT}/ads`]: page([{ id: c.ad, ...on, ...more.ad }]),
  };
}
/** Spent this month up to yesterday, as an earlier sync saved it. */
const spentBefore = (amountMinor: number, account = ACCOUNT) =>
  db().adMetricsDaily.createMany({
    data: [
      { date: '2027-01-02', spend: amountMinor },
      { date: TODAY, spend: 0 },
    ].map(({ date, spend }) => ({
      businessId: b.id,
      level: 'account' as const,
      adAccountExternalId: account,
      metaObjectId: account,
      date: new Date(`${date}T00:00:00.000Z`),
      currency: 'INR',
      spendMinor: BigInt(spend),
      impressions: 0n,
      reach: 0n,
      clicks: 0n,
      leads: 0,
      ctr: 0,
      cpmMinor: 0n,
      frequency: 0,
      syncedAt: NOW,
    })),
  });

describe('who may, and what', () => {
  it('checks role, input and business on every route', async () => {
    const c = await live();
    const budget = { budget: inr(55_000) };
    for (const [method, path, body] of [
      ['post', '/pause', undefined],
      ['post', '/resume', undefined],
      ['put', '/budget', budget],
    ] as const) {
      const at = `/campaigns/${c.id}${path}`;
      expectError(await b.call(method, at, body, b.viewer), 403, 'FORBIDDEN');
      expectError(await other.call(method, at, body, other.owner), 404, 'NOT_FOUND');
    }
    const path = `/campaigns/${c.id}/budget`;
    for (const body of [
      {},
      { budget: inr(0) },
      { budget: { amountMinor: 1.5, currency: 'INR' } },
      { budget: { amountMinor: 50_000, currency: 'USD' } },
      { ...budget, force: true },
    ]) {
      expectError(await b.call('put', path, body, b.owner), 400, 'VALIDATION_ERROR');
    }
    for (const query of ['from=2027-01-10&to=2027-01-09', 'from=yesterday']) {
      expectError(await b.call('get', `/campaigns?${query}`), 400, 'VALIDATION_ERROR');
      expectError(await b.call('get', `/campaigns/${c.id}?${query}`), 400, 'VALIDATION_ERROR');
    }
    // Pause all is for Owners and Admins.
    for (const who of [b.editor, b.viewer]) {
      expectError(await b.call('post', '/campaigns/pause-all', {}, who), 403, 'FORBIDDEN');
    }
    const all = (body: object, on: Business = b) =>
      on.call('post', '/campaigns/pause-all', body, on.owner);
    expectError(await all({ adAccountExternalId: 'act_1' }), 400, 'VALIDATION_ERROR');
    // An ad account of another business does not exist.
    expectError(await all({ adAccountExternalId: ACCOUNT }, other), 404, 'NOT_FOUND');
    expect((await all({}, other)).body).toEqual({ campaignIds: [] });
    await h.deliverEmails();
    expect(posts()).toEqual([]);
    expect((await get(c)).status).toBe('active');
  });
});

describe('pause', () => {
  it('an Editor’s runs at once, also with both switches off; pressed twice it is one pause', async () => {
    const c = await live();
    meta.publishing.platformEnabled = false;
    await flag(false);
    expect((await get(c)).actions).toMatchObject({ pause: true, resume: false, editBudget: true });
    const asked = await ok(act(c, 'pause'));
    expect(asked).toMatchObject({
      status: 'active',
      inProgress: true,
      change: { kind: 'pause', status: 'in_progress' },
      pendingApproval: null,
    });
    expect((await ok(act(c, 'pause'))).change?.kind).toBe('pause');
    await h.deliverEmails();
    expect(posts()).toEqual([[c.meta, 'status=PAUSED']]);
    expect(await get(c)).toMatchObject({
      status: 'paused',
      pausedReason: 'person',
      inProgress: false,
      change: null,
      actions: { pause: false, resume: true, editBudget: true },
    });
    const [logged] = await activity(b, 'campaign.pause_requested');
    expect(logged).toMatchObject({
      actor: { type: 'user', name: b.editor.name },
      metadata: { cause: 'person' },
    });
    // Paused already: the same answer, nothing sent.
    expect((await ok(act(c, 'pause'))).status).toBe('paused');
  });

  it.each(['assist', 'autopilot'] as const)(
    'the AI’s waits for approval, in %s too',
    async (autonomyLevel) => {
      const c = await live();
      await db().business.updateMany({ data: { autonomyLevel } });
      await expect(asAi((s) => s.pause(c.id))).rejects.toThrow('needs a reason');
      const waiting = await asAi((s) => s.pause(c.id, 'No leads for a week.'));
      expect(waiting).toMatchObject({
        status: 'active',
        change: null,
        pendingApproval: { change: 'pause' },
      });
      await h.deliverEmails();
      expect(posts()).toEqual([]);
      expect((await approve(waiting.pendingApproval?.id)).status).toBe(200);
      await h.deliverEmails();
      expect(posts()).toEqual([[c.meta, 'status=PAUSED']]);
      expect(await get(c)).toMatchObject({
        status: 'paused',
        pausedReason: 'ai',
        pendingApproval: null,
      });
    },
  );

  it('a member does not wait for the AI’s request', async () => {
    const c = await live();
    await asAi((s) => s.pause(c.id, 'No leads.'));
    await ok(act(c, 'pause'));
    await h.deliverEmails();
    expect((await get(c)).status).toBe('paused');
  });

  it('does not arrive: still shown as running, and people are told to pause it in Ads Manager', async () => {
    const c = await live();
    answer({ [`POST ${c.meta}`]: refused, [c.meta]: down });
    await ok(act(c, 'pause'));
    await h.deliverEmails();
    const after = await get(c);
    expect(after).toMatchObject({
      status: 'active',
      change: { kind: 'pause', status: 'failed' },
      actions: { pause: true },
    });
    expect(after.change?.message).toContain('may still be running');
    expect(after.change?.message).not.toContain('Nothing is running');
    expect((await told('campaign.pause_failed'))[0]).toMatchObject({ entity: { id: c.id } });
    expect((await told('campaign.pause_failed', b.editor))[0]?.entity?.id).toBe(c.id);

    // Meta is down for a moment: the job tries again by itself.
    const seconds = await live();
    answer({ [`POST ${seconds.meta}`]: [down, fixture('object-changed')] });
    await ok(act(seconds, 'pause'));
    await expect(h.deliverEmails(5)).rejects.toThrow();
    expect((await get(seconds)).change?.status).toBe('in_progress');
    await h.deliverEmails(5);
    expect((await get(seconds)).status).toBe('paused');
  });

  it('gone from Meta: ended, not a failure', async () => {
    const c = await live();
    answer({ [`POST ${c.meta}`]: refused, [c.meta]: refused });
    await ok(act(c, 'pause'));
    await h.deliverEmails();
    expect(await get(c)).toMatchObject({ status: 'ended', actions: { pause: false } });
  });
});

describe('resume', () => {
  const paused = () => live({}, { full: true, state: 'paused' });

  it('checks again, then switches the campaign on last; an Editor needs no approval', async () => {
    const c = await paused();
    await db().adSet.updateMany({ where: { campaignId: c.id }, data: { metaState: 'paused' } });
    const asked = await ok(act(c, 'resume'));
    expect(asked).toMatchObject({ status: 'paused', change: { kind: 'resume' } });
    await h.deliverEmails();
    // The time without leads is counted from here (day 23).
    const row = await db().campaign.findFirst({ where: { id: c.id } });
    expect(row?.runningSince).toEqual(h.clock.now);
    expect(posts()).toEqual([
      [c.adSet, 'status=ACTIVE'],
      [c.meta, 'status=ACTIVE'],
    ]);
    // The ad account and what it spent were read live before.
    const paths = meta.requests().map((r) => r.url.pathname.replace(/^\/v\d+\.\d+\//, ''));
    expect(paths.indexOf(`act_${ACCOUNT}/insights`)).toBeGreaterThanOrEqual(0);
    expect(paths.indexOf(`act_${ACCOUNT}`)).toBeLessThan(paths.indexOf(c.adSet));
    expect(await get(c)).toMatchObject({
      status: 'active',
      pausedReason: null,
      change: null,
      delivery: { status: 'in_review' },
    });
  });

  it.each<[string, () => unknown, string]>([
    [
      'the platform switch',
      () => {
        meta.publishing.platformEnabled = false;
      },
      'switched off',
    ],
    ['the business’s switch', () => flag(false), 'switched off'],
    [
      'no payment method',
      () => {
        const active = fixture('ad-account-active');
        const body = { ...(active.body as object), funding_source: undefined };
        answer({ [`act_${ACCOUNT}`]: { ...active, body } });
      },
      'payment method',
    ],
    [
      'the ad account was stopped',
      () => {
        answer({ [`act_${ACCOUNT}`]: fixture('ad-account-disabled') });
      },
      '',
    ],
    [
      'the lead form was archived',
      () => db().leadForm.updateMany({ where: { id: formId }, data: { status: 'archived' } }),
      'collects leads',
    ],
    [
      'Meta’s numbers of this minute reach the limit',
      () => {
        answer(insights(null, '100000'));
      },
      'monthly limit',
    ],
  ])('%s: stays paused, and says why', async (_what, change, text) => {
    const c = await paused();
    await change();
    await ok(act(c, 'resume'));
    await h.deliverEmails();
    await db().leadForm.updateMany({ where: { id: formId }, data: { status: 'active' } });
    expect(posts()).toEqual([]);
    const after = await get(c);
    expect(after).toMatchObject({ status: 'paused', change: { kind: 'resume', status: 'failed' } });
    expect(after.change?.message).toContain(text);
    expect(after.change?.nextStep).toBeTruthy();
    expect((await told('campaign.change_failed', b.editor))[0]?.entity?.id).toBe(c.id);
    expect(after.actions.resume).toBe(true);
  });

  it('is refused at the click when the limit is reached, or the campaign has ended', async () => {
    const c = await paused();
    await spentBefore(LIMIT);
    expectError(await act(c, 'resume'), 409, 'CONFLICT', 'monthly_spend_limit_exceeded');
    // Raising the limit opens it again.
    await cap(3 * LIMIT);
    await ok(act(c, 'resume'));
    const over = await live({ endsAt: new Date(NOW.getTime() - 1000) }, { state: 'paused' });
    expectError(await act(over, 'resume'), 409, 'CONFLICT', 'campaign_state');
  });

  it('no answer when it is switched on: paused again, or counted as running until we know', async () => {
    const c = await paused();
    answer({ [`POST ${c.meta}`]: [down, fixture('object-changed')] });
    await ok(act(c, 'resume'));
    await h.deliverEmails();
    expect(posts().at(-1)).toEqual([c.meta, 'status=PAUSED']);
    expect(await get(c)).toMatchObject({ status: 'paused', change: { status: 'failed' } });

    const unsure = await paused();
    answer({ [`POST ${unsure.meta}`]: down });
    await ok(act(unsure, 'resume'));
    await h.deliverEmails();
    const after = await get(unsure);
    expect(after).toMatchObject({ status: 'active', actions: { pause: true } });
    expect(after.change?.nextStep).toContain('Check in Ads Manager');
  });

  it('a pause overrides a resume under way, and pauses once more after its last call', async () => {
    const c = await paused();
    await ok(act(c, 'resume'));
    // The job of the resume holds the campaign right now.
    await db().campaign.update({
      where: { id: c.id },
      data: { leaseUntil: new Date(NOW.getTime() + 60_000) },
    });
    expect((await get(c)).actions.pause).toBe(true);
    await ok(act(c, 'pause'));
    await h.deliverEmails();
    expect(posts()).toEqual([[c.meta, 'status=PAUSED']]);
    h.clock.now = new Date(NOW.getTime() + 70_000);
    await h.deliverEmails();
    expect(posts()).toEqual([
      [c.meta, 'status=PAUSED'],
      [c.meta, 'status=PAUSED'],
    ]);
    expect((await get(c)).status).toBe('paused');
  });
});

describe('budget', () => {
  it('an Editor: a raise past the amount a day waits, also within 20 %; a cut never does', async () => {
    const key = APPROVAL_LIMITS_SETTING;
    const value = { budgetChangePerDay: inr(5_000) };
    await db().businessSetting.create({ data: { businessId: b.id, key, value } });
    try {
      expect(await ok(setBudget(await live(), 55_000))).toMatchObject({
        change: { status: 'in_progress' },
        pendingApproval: null,
      });
      expect(await ok(setBudget(await live(), 55_100))).toMatchObject({
        change: null,
        pendingApproval: { change: 'budget' },
      });
      // 60 % less.
      expect(await ok(setBudget(await live(), 20_000))).toMatchObject({
        change: { status: 'in_progress', budget: inr(20_000) },
        pendingApproval: null,
      });
    } finally {
      await db().businessSetting.deleteMany({ where: { key } });
    }
  });

  it('up to 20 % a day goes straight through; steps of one day add up, the next day starts anew', async () => {
    const c = await live();
    const asked = await ok(setBudget(c, 57_500));
    expect(asked).toMatchObject({
      budget: inr(50_000),
      change: { kind: 'budget', status: 'in_progress', budget: inr(57_500) },
      pendingApproval: null,
    });
    expectError(await setBudget(c, 58_000), 409, 'CONFLICT', 'change_in_progress');
    await h.deliverEmails();
    expect(posts()).toEqual([[c.meta, 'daily_budget=57500']]);
    expect(await get(c)).toMatchObject({ budget: inr(57_500), change: null });
    expect((await activity(b, 'campaign.budget_changed'))[0]?.metadata).toEqual({
      from: inr(50_000),
      to: inr(57_500),
    });
    // 15 % and then 13 % more: 30 % since the day began.
    const second = await ok(setBudget(c, 65_000));
    expect(second).toMatchObject({ change: null, pendingApproval: { change: 'budget' } });
    await b.call(
      'post',
      `/approvals/${second.pendingApproval?.id ?? ''}/reject`,
      { note: 'No' },
      b.owner,
    );
    h.clock.now = new Date(NOW.getTime() + 86_400_000);
    expect(await ok(setBudget(c, 65_000))).toMatchObject({ change: { status: 'in_progress' } });
  });

  it('more needs approval from an Editor; approving applies it, an Owner needs nobody', async () => {
    const c = await live();
    const waiting = await ok(setBudget(c, 61_000));
    expect(waiting).toMatchObject({
      budget: inr(50_000),
      pendingApproval: { change: 'budget' },
      actions: { resume: false, editBudget: false, pause: true },
    });
    expectError(await setBudget(c, 52_000), 409, 'CONFLICT', 'change_pending');
    await h.deliverEmails();
    expect(posts()).toEqual([]);
    expect((await approve(waiting.pendingApproval?.id)).status).toBe(200);
    await h.deliverEmails();
    expect(posts()).toEqual([[c.meta, 'daily_budget=61000']]);
    expect(await get(c)).toMatchObject({ budget: inr(61_000), pendingApproval: null });

    const own = await live();
    await ok(setBudget(own, 90_000, b.owner));
    await h.deliverEmails();
    expect((await get(own)).budget).toEqual(inr(90_000));
  });

  it('an approved change is not written over a budget that moved meanwhile', async () => {
    const c = await live();
    const waiting = await ok(setBudget(c, 70_000));
    await db().campaign.update({ where: { id: c.id }, data: { budgetMinor: 45_000n } });
    expectError(await approve(waiting.pendingApproval?.id), 409, 'CONFLICT');
    await h.deliverEmails();
    expect(posts()).toEqual([]);
  });

  it('the limit counts what is spent and what is planned; spending less is never refused', async () => {
    const c = await live();
    // 18 days left at ₹500 are ₹9,000; ₹90,000 are spent.
    await spentBefore(9_000_000);
    const over = await setBudget(c, 59_000);
    expectError(over, 409, 'CONFLICT', 'monthly_spend_limit_exceeded');
    expect((over.body as { error: { message: string } }).error.message).toContain(
      '₹90,000 is already spent',
    );
    await ok(setBudget(c, 45_000));
    await h.deliverEmails();
    expect((await get(c)).budget).toEqual(inr(45_000));
  });

  it('respects the switches, and goes to the ad set when the budget is there', async () => {
    const c = await live({
      budgetLevel: 'ad_set',
      budgetType: 'lifetime',
      endsAt: new Date('2027-01-30'),
    });
    await flag(false);
    await ok(setBudget(c, 55_000));
    await h.deliverEmails();
    expect(posts()).toEqual([]);
    expect(await get(c)).toMatchObject({
      budget: inr(50_000),
      change: { kind: 'budget', status: 'failed' },
    });
    await flag(true);
    await ok(setBudget(c, 55_000));
    await h.deliverEmails();
    expect(posts()).toEqual([[c.adSet, 'lifetime_budget=55000']]);
  });
});

describe('pause all', () => {
  const pauseAll = async (body: object = {}) => {
    const res = await b.call('post', '/campaigns/pause-all', body, b.owner);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    return pauseAllCampaignsResponseSchema.parse(res.body).campaignIds;
  };

  it('stops what runs, what is being published and what will start, with the switches off', async () => {
    const running = await live();
    const making = await live({
      status: 'publishing',
      publishStep: 'ad',
      activatedAt: null,
      metaState: 'paused',
      jobId: 'publish-job',
      leaseUntil: new Date(NOW.getTime() + 60_000),
    });
    const task = await db().scheduledTask.create({
      data: {
        businessId: b.id,
        kind: 'meta.campaign_start',
        module: 'meta_ads',
        title: 'Start campaign',
        payload: {},
        status: 'scheduled',
        runAt: new Date('2027-01-20'),
        nextRunAt: new Date('2027-01-20'),
        createdByType: 'system',
        timezone: 'Asia/Kolkata',
      },
    });
    const later = await live({
      status: 'scheduled',
      activatedAt: null,
      metaState: 'paused',
      scheduledTaskId: task.id,
    });
    const off = await live({}, { state: 'paused' });
    meta.publishing.platformEnabled = false;
    await flag(false);
    expect((await pauseAll()).sort()).toEqual([running.id, making.id, later.id].sort());
    await h.deliverEmails();
    expect(posts()).toEqual(
      expect.arrayContaining([
        [running.meta, 'status=PAUSED'],
        [making.meta, 'status=PAUSED'],
        [making.adSet, 'status=PAUSED'],
        [making.ad, 'status=PAUSED'],
      ]),
    );
    expect(posts()).toHaveLength(4);
    expect((await get(running)).status).toBe('paused');
    expect(await get(making)).toMatchObject({
      status: 'blocked',
      problem: { code: 'stopped_by_pause' },
      actions: { retry: false, resume: true, deleteCreated: true },
    });
    expect((await get(later)).statusText).toContain('paused in Scheduled Tasks');
    expect((await get(off)).status).toBe('paused');
    expect((await activity(b, 'campaign.pause_all_requested'))[0]).toMatchObject({
      actor: { name: b.owner.name },
      metadata: { campaigns: 3 },
    });
    // A call of the publish may still have been on its way.
    h.clock.now = new Date(NOW.getTime() + 70_000);
    await h.deliverEmails();
    expect(posts().filter(([id]) => id === making.meta)).toHaveLength(2);
    expect(await pauseAll()).toEqual([later.id]);
  });

  it('one ad account only; one that Meta refuses does not stop the others', async () => {
    const mine = await live();
    const broken = await live();
    const elsewhere = await live({ adAccountExternalId: OTHER_ACCOUNT });
    answer({ [`POST ${broken.meta}`]: refused, [broken.meta]: down });
    expect((await pauseAll({ adAccountExternalId: ACCOUNT })).sort()).toEqual(
      [mine.id, broken.id].sort(),
    );
    await h.deliverEmails();
    expect((await get(mine)).status).toBe('paused');
    expect(await get(broken)).toMatchObject({ status: 'active', change: { status: 'failed' } });
    expect((await get(elsewhere)).status).toBe('active');
  });
});

describe('on hold (day 21, D31)', () => {
  const pauseAll = async (as: TestUser = b.owner) => {
    const res = await b.call('post', '/campaigns/pause-all', {}, as);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    await h.deliverEmails();
  };
  const onHold = async (): Promise<Live> => {
    const c = await live({}, { full: true });
    await pauseAll();
    answer({});
    return c;
  };

  it('"Pause all" says who, when and why; a pause of one campaign makes no hold', async () => {
    const c = await onHold();
    expect(await get(c)).toMatchObject({
      status: 'paused',
      hold: {
        kind: 'pause_all',
        at: NOW.toISOString(),
        by: { type: 'user', name: b.owner.name },
        reason: '"Pause all campaigns" stopped it. An Owner or Admin has to resume it.',
      },
      actions: { retry: false, resume: true },
    });
    const listed = campaignListSchema
      .parse((await b.call('get', '/campaigns?limit=100')).body)
      .data.find((one) => one.id === c.id);
    expect(listed?.hold?.by.name).toBe(b.owner.name);
    const one = await live();
    await ok(act(one, 'pause'));
    await h.deliverEmails();
    expect(await get(one)).toMatchObject({ status: 'paused', hold: null });
  });

  it('an Editor and the AI are refused; the Owner resumes it, and only then the hold goes', async () => {
    const c = await onHold();
    for (const action of ['resume', 'retry']) {
      expectError(await act(c, action), 409, 'CONFLICT', 'campaign_on_hold');
    }
    expectError(await act(c, 'retry', b.owner), 409, 'CONFLICT', 'campaign_on_hold');
    const why = 'Leads fell.';
    const refusal = { details: { reason: 'campaign_on_hold' } };
    await expect(asAi((s) => s.resume(c.id, why))).rejects.toMatchObject(refusal);
    await expect(
      asAi((s) => s.setBudget(c.id, { budget: inr(51_000) }, why)),
    ).rejects.toMatchObject(refusal);
    await h.deliverEmails();
    expect(posts()).toEqual([]);

    // A check that fails leaves it paused and on hold.
    await flag(false);
    await ok(act(c, 'resume', b.owner));
    await h.deliverEmails();
    expect(await get(c)).toMatchObject({ status: 'paused', hold: { kind: 'pause_all' } });
    await flag(true);
    expect((await ok(act(c, 'resume', b.owner))).hold).not.toBeNull();
    await h.deliverEmails();
    expect(await get(c)).toMatchObject({ status: 'active', hold: null });
    expect((await activity(b, 'campaign.resumed'))[0]?.metadata).toMatchObject({
      holdLifted: 'pause_all',
    });
    // Free again for everyone.
    await ok(act(c, 'pause'));
    await h.deliverEmails();
    await ok(act(c, 'resume'));
  });

  it('approvals asked for before the hold do not go around it', async () => {
    const c = await live({}, { full: true });
    const asked = await asAi((s) => s.setBudget(c.id, { budget: inr(55_000) }, 'It does well.'));
    expect(asked.pendingApproval).toMatchObject({ change: 'budget' });
    await pauseAll();
    answer({});
    expectError(await approve(asked.pendingApproval?.id), 409, 'CONFLICT', 'campaign_on_hold');

    await b.call('post', `/approvals/${asked.pendingApproval?.id ?? ''}/cancel`, {}, b.owner);
    await db().campaign.update({
      where: { id: c.id },
      data: { holdKind: null, heldAt: null, heldByType: null, heldByUserId: null },
    });
    const resume = await asAi((s) => s.resume(c.id, 'It does well.'));
    await db().campaign.update({
      where: { id: c.id },
      data: { holdKind: 'pause_all', heldAt: NOW, heldByType: 'user' },
    });
    expectError(await approve(resume.pendingApproval?.id), 409, 'CONFLICT', 'campaign_on_hold');
    await h.deliverEmails();
    expect(posts()).toEqual([]);
    await b.call('post', `/approvals/${resume.pendingApproval?.id ?? ''}/cancel`, {}, b.owner);
  });

  it('members may still pause it and change its budget', async () => {
    const c = await onHold();
    await ok(setBudget(c, 45_000));
    await h.deliverEmails();
    expect(await get(c)).toMatchObject({ budget: inr(45_000), hold: { kind: 'pause_all' } });
  });

  it('switched on in Ads Manager: runs, stays on hold; an Owner’s resume checks it, or pauses it', async () => {
    const c = await onHold();
    answer(onMeta(c));
    await sync('status');
    h.clock.now = NOW;
    expect(await get(c)).toMatchObject({
      status: 'active',
      hold: { kind: 'pause_all' },
      actions: { pause: true, resume: true, retry: false },
    });
    expectError(await act(c, 'resume'), 409, 'CONFLICT', 'campaign_on_hold');
    await flag(false);
    await ok(act(c, 'resume', b.owner));
    await h.deliverEmails();
    expect(posts()).toEqual([[c.meta, 'status=PAUSED']]);
    expect(await get(c)).toMatchObject({
      status: 'paused',
      change: { kind: 'resume', status: 'failed' },
      hold: { kind: 'pause_all' },
    });
    await flag(true);
    await ok(act(c, 'resume', b.owner));
    await h.deliverEmails();
    expect(await get(c)).toMatchObject({ status: 'active', hold: null });
  });

  it('at the monthly limit: only after the limit is raised, or in the new month', async () => {
    const c = await live(
      { holdKind: 'monthly_limit', heldAt: NOW, heldByType: 'system' },
      { state: 'paused' },
    );
    await spentBefore(LIMIT);
    expectError(await act(c, 'resume', b.owner), 409, 'CONFLICT', 'campaign_on_hold');
    // 1 February in India, still January in UTC.
    h.clock.now = new Date('2027-01-31T19:00:00.000Z');
    expectError(await act(c, 'resume'), 409, 'CONFLICT', 'campaign_on_hold');
    await ok(act(c, 'resume', b.owner));
  });
});

describe('insights', () => {
  it('the same day again updates its rows; the list and the detail show them', async () => {
    const c = await live();
    answer(insights(c, '200.5', { leads: 2 }));
    const task = await sync('insights');
    expect(task).toMatchObject({ status: 'scheduled', repeatPattern: '0 * * * *' });
    const count = () => db().adMetricsDaily.count();
    // Campaign, ad set and ad today; the ad account for each day of the month so far.
    expect(await count()).toBe(3 + 14);
    // Four calls to Meta for the ad account, however many campaigns.
    expect(meta.requests()).toHaveLength(4);
    h.clock.now = NOW;
    answer(insights(c, '412.5', { leads: 5 }));
    await sync('insights');
    expect(await count()).toBe(3 + 14);
    const row = await db().adMetricsDaily.findFirst({ where: { level: 'campaign' } });
    expect(row).toMatchObject({
      spendMinor: 41_250n,
      impressions: 1_000n,
      reach: 800n,
      clicks: 20n,
      linkClicks: 12n,
      leads: 5,
      cpmMinor: 4_125n,
      campaignId: c.id,
    });
    expect([Number(row?.ctr), Number(row?.frequency)]).toEqual([2, 1.25]);

    const results = { spent: inr(41_250), leads: 5, costPerLead: inr(8_250) };
    const detail = await get(c);
    expect(detail.results).toMatchObject(results);
    expect(detail.adSets).toMatchObject([
      { metaId: c.adSet, results, ads: [{ metaId: c.ad, results }] },
    ]);
    const list = async (query: string) =>
      campaignListSchema
        .parse((await b.call('get', `/campaigns?${query}`)).body)
        .data.find((one) => one.id === c.id)?.results;
    expect(await list('limit=100')).toMatchObject(results);
    expect(await list(`limit=100&from=${TODAY}&to=${TODAY}`)).toMatchObject(results);
    expect(await list('limit=100&to=2027-01-13')).toEqual({
      spent: inr(0),
      leads: 0,
      costPerLead: null,
      syncedAt: null,
    });
    const limit = await b.call('get', `/connections/meta/ad-accounts/${b.assetId}/spend-limit`);
    expect(adSpendLimitSchema.parse(limit.body).spentThisMonth).toMatchObject({
      month: '2027-01',
      spent: inr(41_250),
      percent: 0,
    });
  });

  it('every night the last 7 days again; only campaigns that run or stopped within 7 days', async () => {
    const c = await live();
    const recent = await live({ status: 'ended', endedAt: new Date('2027-01-10') });
    const old = await live({ status: 'ended', endedAt: new Date('2027-01-01') });
    answer(insights(c, '100'));
    const task = await sync('resync');
    expect(h.clock.now.toISOString()).toBe('2027-01-14T21:30:01.000Z');
    expect(task).toMatchObject({
      status: 'scheduled',
      runAt: new Date('2027-01-15T21:30:00.000Z'),
    });
    const [asked] = meta
      .requests()
      .map((r) => r.url.searchParams)
      .filter((q) => q.get('level') === 'campaign');
    expect(JSON.parse(asked?.get('time_range') ?? '')).toEqual({
      since: '2027-01-08',
      until: '2027-01-15',
    });
    expect(asked?.get('filtering')).toContain(c.meta);
    expect(asked?.get('filtering')).toContain(recent.meta);
    expect(asked?.get('filtering')).not.toContain(old.meta);
  });

  it('days read before link clicks existed are read again once, also of campaigns that ended (day 22)', async () => {
    const c = await live();
    const ended = await live({ status: 'ended', endedAt: new Date('2027-01-01') });
    const old = (campaignId: string, metaObjectId: string, day: string) => ({
      businessId: b.id,
      level: 'campaign' as const,
      adAccountExternalId: ACCOUNT,
      metaObjectId,
      campaignId,
      date: new Date(`${day}T00:00:00.000Z`),
      currency: 'INR',
      spendMinor: 100n,
      impressions: 10n,
      reach: 10n,
      clicks: 5n,
      leads: 0,
      ctr: 0,
      cpmMinor: 0n,
      frequency: 0,
      syncedAt: NOW,
    });
    await db().adMetricsDaily.createMany({
      data: [
        old(c.id, c.meta, '2026-12-20'),
        old(c.id, c.meta, '2026-12-21'),
        old(ended.id, ended.meta, '2026-12-30'),
      ],
    });
    answer(insights(c, '100', { day: '2026-12-20' }));
    await sync('resync');
    const since = () =>
      meta
        .requests()
        .map((r) => r.url.searchParams)
        .filter((q) => q.get('level') === 'campaign' && q.has('time_increment'))
        .map((q) => (JSON.parse(q.get('time_range') ?? '') as { since: string }).since);
    expect(since()).toEqual(['2026-12-20']);
    const rows = await db().adMetricsDaily.findMany({
      where: { level: 'campaign' },
      orderBy: { date: 'asc' },
    });
    // Meta answered for the first day only: the others had no link clicks, and are not asked again.
    expect(rows.map((row) => row.linkClicks)).toEqual([12n, 0n, 0n]);
    answer(insights(c, '100'));
    await sync('resync');
    expect(since()).toEqual(['2027-01-09']);
  });

  it('every night, with one more call: how often one person saw it in the last 7 full days (day 21)', async () => {
    const c = await live();
    const unseen = await live();
    answer(insights(c, '100'));
    const updatedAt = async () =>
      (await db().campaign.findFirst({ where: { id: c.id } }))?.updatedAt.getTime();
    const before = await updatedAt();
    await sync('resync');
    expect(meta.requests()).toHaveLength(5);
    const whole = meta
      .requests()
      .map((r) => r.url.searchParams)
      .filter((q) => !q.has('time_increment'));
    expect(whole.map((q) => JSON.parse(q.get('time_range') ?? '') as unknown)).toEqual([
      { since: '2027-01-08', until: '2027-01-14' },
    ]);
    const frequency = async (one: Live) => {
      const row = await db().campaign.findFirst({ where: { id: one.id } });
      return [Number(row?.frequencyLast7Days), row?.frequencyUntil?.toISOString().slice(0, 10)];
    };
    expect(await frequency(c)).toEqual([1.25, '2027-01-14']);
    // Meta left it out: nobody saw it.
    expect(await frequency(unseen)).toEqual([0, '2027-01-14']);
    // Not a change of the campaign: the status sync compares with that time.
    expect(await updatedAt()).toBe(before);
  });

  it('nothing runs any more: the tasks end and ask Meta nothing', async () => {
    for (const which of ['status', 'insights', 'resync'] as const) {
      h.clock.now = NOW;
      expect((await sync(which))?.status).toBe('done');
    }
    expect(meta.requests()).toEqual([]);
  });

  it('a total budget that is nearly spent is told once', async () => {
    const c = await live({
      budgetType: 'lifetime',
      budgetMinor: 100_000n,
      endsAt: new Date('2027-02-01'),
    });
    answer(insights(c, '900'));
    await sync('insights');
    h.clock.now = NOW;
    await sync('insights');
    const mine = (await told('campaign.budget_nearly_spent')).filter((n) => n.entity?.id === c.id);
    expect(mine).toHaveLength(1);
  });
});

describe('the monthly limit', () => {
  it('80 % and 90 % are told once each; at 100 % this ad account’s campaigns are paused, and only those', async () => {
    const limit = 20_000_000;
    await cap(limit);
    const [one, two] = [await live(), await live()];
    const elsewhere = await live({ adAccountExternalId: OTHER_ACCOUNT });
    answer(insights(null, '1', { account: OTHER_ACCOUNT }));
    const near = async () => (await told('ads.monthly_limit_near')).length;
    const before = await near();
    const spend = async (rupees: string) => {
      h.clock.now = NOW;
      answer(insights(null, rupees));
      await sync('insights');
    };
    await spend('159999');
    expect(await near()).toBe(before);
    await spend('160000');
    await spend('170000');
    expect(await near()).toBe(before + 1);
    await spend('180000');
    await spend('199999');
    expect(await near()).toBe(before + 2);
    expect(posts()).toEqual([]);
    const warnings = async () =>
      campaignListSchema
        .parse((await b.call('get', '/campaigns')).body)
        .warnings?.filter((w) => w.adAccount.externalId === ACCOUNT)
        .map((w) => w.code);
    expect(await warnings()).toContain('monthly_limit_near');

    // The switches do not matter to a pause.
    meta.publishing.platformEnabled = false;
    await spend('200000');
    await h.deliverEmails();
    expect(
      posts()
        .map(([id]) => id)
        .sort(),
    ).toEqual([one.meta, two.meta].sort());
    for (const c of [one, two]) {
      expect(await get(c)).toMatchObject({ status: 'paused', pausedReason: 'monthly_limit' });
    }
    expect((await get(elsewhere)).status).toBe('active');
    expect(await warnings()).toContain('monthly_limit_reached');
    expect(await told('ads.monthly_limit_reached')).toHaveLength(1);
    expect(await told('ads.monthly_limit_reached', b.editor)).toHaveLength(0);
    const [logged] = await activity(b, 'campaign.pause_requested');
    expect(logged).toMatchObject({
      actor: { type: 'system' },
      metadata: { cause: 'monthly_limit' },
    });
    expect(logged?.reason).toContain('Monthly spend limit reached');
    // Again: nobody is told twice, nothing is paused twice, nothing starts by itself.
    await spend('200001');
    expect(posts()).toEqual([]);
    expect(await told('ads.monthly_limit_reached')).toHaveLength(1);
    const held = await get(one);
    expect(held).toMatchObject({
      hold: { kind: 'monthly_limit', by: { type: 'system', userId: null, name: null } },
      actions: { resume: true, retry: false },
    });
    expect(held.hold?.reason).toContain('Monthly spend limit reached');
    // Not while the limit is reached, not even for the Owner; then not for an Editor.
    expectError(await act(one, 'resume', b.owner), 409, 'CONFLICT', 'campaign_on_hold');
    await cap(4 * limit);
    expectError(await act(one, 'resume'), 409, 'CONFLICT', 'campaign_on_hold');
    await ok(act(one, 'resume', b.owner));
  });

  it('the new month counts from zero', async () => {
    const c = await live({}, { state: 'paused' });
    await spentBefore(LIMIT);
    expectError(await act(c, 'resume'), 409, 'CONFLICT', 'monthly_spend_limit_exceeded');
    // 1 February in India, still January in UTC.
    h.clock.now = new Date('2027-01-31T19:00:00.000Z');
    await ok(act(c, 'resume'));
  });
});

describe('changes made in Ads Manager', () => {
  it('name, status and budget are taken over, logged and never undone', async () => {
    const c = await live();
    answer(
      onMeta(c, {
        campaign: { name: 'New year offer', status: 'PAUSED', daily_budget: '80000' },
        ad: { effective_status: 'CAMPAIGN_PAUSED' },
      }),
    );
    const task = await sync('status');
    expect(task).toMatchObject({ status: 'scheduled', repeatPattern: '*/15 * * * *' });
    // Four calls for the ad account.
    expect(meta.requests()).toHaveLength(4);
    expect(posts()).toEqual([]);
    const after = await get(c);
    expect(after).toMatchObject({
      name: 'New year offer',
      status: 'paused',
      pausedReason: 'outside',
      budget: inr(80_000),
      delivery: { status: 'paused' },
      outsideChange: { fields: ['name', 'status', 'budget'] },
    });
    expect((await activity(b, 'campaign.changed_outside'))[0]).toMatchObject({
      actor: { type: 'system' },
      entity: { id: c.id },
      metadata: { fields: ['status', 'name', 'budget'], to: { budget: 80_000 } },
    });
    // The same again is no new change.
    const logged = (await activity(b, 'campaign.changed_outside')).length;
    h.clock.now = new Date(h.clock.now.getTime() + 3_600_000);
    await sync('status');
    expect((await activity(b, 'campaign.changed_outside')).length).toBe(logged);
    // Switched on there: runs here too, so the limit and a pause know about it.
    answer(onMeta(c, { campaign: { name: 'New year offer', daily_budget: '80000' } }));
    await sync('status');
    expect(await get(c)).toMatchObject({ status: 'active', pausedReason: null });
  });

  it('our own name and budget are no change; our change under way is left alone', async () => {
    const c = await live();
    answer(onMeta(c));
    await sync('status');
    expect(await get(c)).toMatchObject({ outsideChange: null, delivery: { status: 'running' } });
    await ok(setBudget(c, 55_000));
    answer(onMeta(c, { campaign: { daily_budget: '70000' } }));
    await db().outboxEvent.updateMany({ where: { sentAt: null }, data: { sentAt: new Date() } });
    h.clock.now = new Date(h.clock.now.getTime() - 14 * 60_000);
    await sync('status');
    expect(await get(c)).toMatchObject({ budget: inr(50_000), change: { kind: 'budget' } });
  });

  it('deleted there, or its end date passed: ended', async () => {
    const gone = await live();
    const over = await live({ endsAt: new Date(NOW.getTime() + 60_000) });
    const { [`act_${ACCOUNT}/campaigns`]: list, ...rest } = onMeta(over, {
      adSet: { end_time: '2027-01-14T11:31:00+0530' },
    });
    answer({ ...rest, [`act_${ACCOUNT}/campaigns`]: list ?? [], [gone.meta]: refused });
    await sync('status');
    expect(await get(gone)).toMatchObject({
      status: 'ended',
      statusText: 'Deleted in Meta Ads Manager.',
    });
    expect(await get(over)).toMatchObject({ status: 'ended', statusText: 'Ended.' });
  });

  it('a rejected ad is told once', async () => {
    const c = await live();
    answer(onMeta(c, { ad: { effective_status: 'DISAPPROVED' } }));
    await sync('status');
    await sync('status');
    const mine = (await told('campaign.ad_rejected')).filter((n) => n.entity?.id === c.id);
    expect(mine).toHaveLength(1);
    expect((await get(c)).delivery?.status).toBe('rejected');
  });

  it('an ad account that can no longer run ads is told once, within one status sync', async () => {
    await live();
    const noPixels = fixture('adspixels-empty');
    const all: Routes = {
      debug_token: fixture('debug-token'),
      'me/permissions': fixture('permissions-all'),
      '9876543210': fixture('business'),
      act_1001001002: fixture('ad-account-disabled'),
      [`act_${ACCOUNT}/adspixels`]: noPixels,
      'act_1001001002/adspixels': noPixels,
      [`act_${ACCOUNT}/promote_pages`]: page([]),
      'act_1001001002/promote_pages': fixture('error-permission'),
      '2001001001': fixture('page'),
      '2001001001?fields=access_token': fixture('page-token'),
      '3001001001': fixture('ig-user'),
    };
    const asset = { kind: 'ad_account' as const, externalId: ACCOUNT };
    await db().connectedAsset.updateMany({ where: asset, data: { selected: true } });
    answer({ ...all, [`act_${ACCOUNT}`]: fixture('ad-account-no-payment') });
    await sync('status');
    await sync('status');
    expect(await told('meta.ad_account_cannot_run')).toHaveLength(1);
    // Mended in Meta: seen by the next sync.
    answer({ ...all, [`act_${ACCOUNT}`]: fixture('ad-account-active') });
    await sync('status');
    const after = await db().connectedAsset.findFirst({ where: asset });
    expect(after?.details).toMatchObject({ canRunAds: true });
  });

  it('Meta does not answer: nothing changes, and the task goes on', async () => {
    const c = await live();
    answer({ [`act_${ACCOUNT}/campaigns`]: down });
    expect((await sync('status'))?.status).toBe('scheduled');
    expect((await get(c)).status).toBe('active');
  });
});

describe('Facebook stops accepting the connection in the middle of a sync (Week 10)', () => {
  const connection = () => db().connectedAccount.findFirstOrThrow({ where: { provider: 'meta' } });

  it('asks for a reconnect, tells the Owners once, changes nothing else; the tasks wait', async () => {
    const c = await live();
    const before = await connection();
    // The account answers, the campaigns do not any more.
    answer({ [`act_${ACCOUNT}/campaigns`]: fixture('error-token-invalid') });
    try {
      const task = await sync('status');
      expect(task?.status).toBe('scheduled');
      expect(await connection()).toMatchObject({ status: 'needs_reconnect' });
      expect((await get(c)).status).toBe('active');
      const mine = await told('meta.connection_needs_reconnect');
      expect(mine).toHaveLength(1);
      expect(mine[0]?.link).toBe(`/b/${b.id}/settings/connections`);
      expect(await told('meta.connection_needs_reconnect', b.editor)).toEqual([]);

      // The next sync and the daily check say it again to nobody.
      await sync('status');
      answer({ debug_token: fixture('debug-token-invalid') });
      await asSystem(() => meta.connections.checkToken(before.id));
      expect(await told('meta.connection_needs_reconnect')).toHaveLength(1);
    } finally {
      await db().connectedAccount.update({
        where: { id: before.id },
        data: { status: before.status, reconnectReason: null },
      });
      if (before.secretId !== null) {
        const secretId = before.secretId;
        await asSystem(() => meta.vault.markStatus(secretId, { status: 'active' }));
      }
    }
  });

  it('a storm of errors from Facebook: every task goes on, nothing is lost or paused', async () => {
    const c = await live();
    answer({
      [`act_${ACCOUNT}`]: down,
      [`act_${ACCOUNT}/campaigns`]: down,
      [`act_${ACCOUNT}/insights`]: down,
    });
    for (const which of ['status', 'insights', 'resync'] as const) {
      expect((await sync(which))?.status, which).toBe('scheduled');
    }
    expect((await get(c)).status).toBe('active');
    expect(posts()).toEqual([]);
    expect((await connection()).status).toBe('active');
  });
});

describe('no leads (day 23)', () => {
  const HOUR = 3_600_000;
  const before = (hours: number) => new Date(NOW.getTime() - hours * HOUR);
  const TYPE = 'leads.none_received';
  // Its own Page ID: one business in the database receives a Page's leads.
  const pageId = `29${String(randomInt(1e10, 9e10))}`;
  const pageState = (data: object) =>
    db().connectedAsset.updateMany({ where: { kind: 'page', externalId: pageId }, data });
  const lead = (at: Date | null) =>
    db().leadForm.updateMany({ where: { id: formId }, data: { lastLeadAt: at } });
  const titles = async (as?: TestUser) => (await told(TYPE, as)).map((n) => n.title);

  beforeAll(async () => {
    await db().connectedAsset.updateMany({
      where: { kind: 'page', externalId: '2001001001' },
      data: { externalId: pageId, name: 'Sunrise Dental' },
    });
    await db().leadForm.updateMany({ where: { id: formId }, data: { pageExternalId: pageId } });
  });
  beforeEach(async () => {
    await db().notification.deleteMany({ where: { type: TYPE } });
    await db().businessSetting.deleteMany({ where: { key: NO_LEADS_ALERT_SETTING } });
    await pageState({ leadWebhookStatus: 'subscribed', leadWebhookChangedAt: before(500) });
    await lead(null);
  });
  afterAll(async () => {
    await pageState({ externalId: '2001001001', leadWebhookStatus: 'not_subscribed' });
    await db().leadForm.updateMany({
      where: { id: formId },
      data: { pageExternalId: '2001001001', lastLeadAt: null },
    });
  });

  it('tells Owners and Admins once after 24 hours, and again only after another lead', async () => {
    const admin = h.user(`no-leads-admin-${String(randomInt(1e9))}`);
    await h.addMember(b.id, b.owner, admin, 'admin');
    await live({ runningSince: before(22) }, { full: true });
    // Each run is an hour later: 23 hours, then 24.
    expect((await sync('noLeads'))?.status).toBe('scheduled');
    expect(await titles()).toEqual([]);
    await sync('noLeads');
    const title = 'No leads from Sunrise Dental in 24 hours — check the form and the connection';
    for (const as of [b.owner, admin]) expect(await titles(as)).toEqual([title]);
    expect(await titles(b.editor)).toEqual([]);
    h.clock.now = new Date(NOW.getTime() + 60 * HOUR);
    await sync('noLeads');
    expect(await titles()).toHaveLength(1);
    // A lead: quiet for a day, then told once more.
    await lead(h.clock.now);
    await sync('noLeads');
    expect(await titles()).toHaveLength(1);
    h.clock.now = new Date(h.clock.now.getTime() + 24 * HOUR);
    await sync('noLeads');
    await sync('noLeads');
    expect(await titles()).toHaveLength(2);
    // It never asks Meta.
    expect(meta.requests().filter((r) => r.url.pathname.includes('lead'))).toEqual([]);
  });

  it('counts from when leads were turned on and the campaign started; the hours are a setting', async () => {
    const c = await live({ runningSince: before(300) }, { full: true });
    const quiet = async () => {
      h.clock.now = NOW;
      await sync('noLeads');
      expect(await titles()).toEqual([]);
    };
    await pageState({ leadWebhookStatus: 'not_subscribed' });
    await quiet();
    await pageState({ leadWebhookStatus: 'subscribed', leadWebhookChangedAt: before(10) });
    await quiet();
    await pageState({ leadWebhookChangedAt: before(500) });
    const change = (data: object) => db().campaign.update({ where: { id: c.id }, data });
    await change({ status: 'paused' });
    await quiet();
    // Resumed ten hours ago; a week ago it was first switched on.
    await change({ status: 'active', runningSince: before(10) });
    await quiet();
    await change({ runningSince: before(300), startsAt: before(5) });
    await quiet();
    await change({ startsAt: null, leadMethod: 'website_form' });
    await quiet();
    await change({ leadMethod: 'instant_form', runningSince: before(40) });
    const key = NO_LEADS_ALERT_SETTING;
    await db().businessSetting.create({ data: { businessId: b.id, key, value: { hours: 48 } } });
    await quiet();
    // Unreadable: 24 hours.
    await db().businessSetting.updateMany({ where: { key }, data: { value: { hours: 'soon' } } });
    h.clock.now = NOW;
    await sync('noLeads');
    expect(await titles()).toHaveLength(1);
  });
});

describe('the spending limit in Meta', () => {
  it('missing: a warning with a next step on the list, the campaign and the checklist', async () => {
    const c = await live();
    const list = async () =>
      campaignListSchema.parse((await b.call('get', '/campaigns')).body).warnings ?? [];
    const warning = {
      code: 'no_account_spending_limit',
      adAccount: { externalId: ACCOUNT },
      nextStep: expect.stringContaining(
        'Set an account spending limit in Meta as a backstop',
      ) as string,
    };
    expect(await list()).toMatchObject([warning]);
    expect((await get(c)).warnings).toMatchObject([warning]);
    const item = async () =>
      (await newDraft(b)).checklist?.items.find((i) => i.key === 'account_spending_limit');
    expect(await item()).toMatchObject({ status: 'warning', fixIn: 'connected_accounts' });
    await db().connectedAsset.updateMany({
      where: { id: b.assetId },
      data: { spendCapMinor: 5_000_000n },
    });
    expect(await list()).toEqual([]);
    expect((await item())?.status).toBe('pass');
    await db().connectedAsset.updateMany({
      where: { id: b.assetId },
      data: { spendCapMinor: null },
    });
  });
});

// Last in this file: it disconnects the business.
describe('the business is deleted (week 5, D36)', () => {
  const eraser = metaBusinessEraser({
    connections: {
      disconnectBySystem: (id, reason) => connections().disconnectBySystem(id, reason),
    },
    now: () => h.clock.now,
  });
  const connections = () => {
    if (h.meta === undefined) throw new Error('meta missing');
    return h.meta.connections;
  };
  const stop = (force = false) =>
    asSystem(() => eraser.stop({ requestedAt: NOW, requestedByUserId: null, force }));
  const connection = () => db().connectedAccount.findFirstOrThrow({ where: { provider: 'meta' } });

  it('pauses every campaign, again when Meta fails, and only then gives up the connection', async () => {
    const running = await live();
    const broken = await live();
    const making = await live({
      status: 'publishing',
      publishStep: 'ad',
      activatedAt: null,
      metaState: 'paused',
      jobId: 'publish-job',
      leaseUntil: new Date(NOW.getTime() + 60_000),
    });
    answer({ [`POST ${broken.meta}`]: refused });
    expect((await b.call('post', '/deletion', undefined, b.owner)).status).toBe(202);
    // The pause was queued with the request itself.
    expect(await stop()).toBe('wait');
    await h.deliverEmails();
    expect(posts()).toEqual(
      expect.arrayContaining([
        [running.meta, 'status=PAUSED'],
        [making.meta, 'status=PAUSED'],
      ]),
    );
    const states = async () =>
      Object.fromEntries(
        (await db().campaign.findMany({ where: { id: { in: [running.id, broken.id] } } })).map(
          (row) => [row.id, [row.metaState, row.changeStatus]],
        ),
      );
    expect(await states()).toEqual({
      [running.id]: ['paused', null],
      [broken.id]: ['active', 'failed'],
    });
    expect((await connection()).status).toBe('active');

    // Meta works again: the next round pauses it.
    answer({ [`POST ${broken.meta}`]: fixture('object-changed') });
    expect(await stop()).toBe('wait');
    await h.deliverEmails();
    expect((await states())[broken.id]).toEqual(['paused', null]);
    // A call of the publish that was stopped may still be on its way.
    await db().campaign.updateMany({ where: { id: making.id }, data: { updatedAt: h.clock.now } });
    expect(await stop()).toBe('wait');
    h.clock.now = new Date(NOW.getTime() + 12 * 60_000);
    answer({ '2001001001/subscribed_apps': page([]) });
    expect(await stop()).toBe('done');
    expect(await connection()).toMatchObject({ status: 'disconnected', secretId: null });
    expect(await stop()).toBe('done');
  });
});
