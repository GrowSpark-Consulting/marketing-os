/**
 * Publishing a campaign through the gateway (Week 3 plan day 19; D29): submit, approval, the build job, the
 * last checks and switching on, retry, delete and the scheduled start. The real app and jobs on the real
 * database; Meta's answers are recorded, never live.
 */
import {
  approvalSchema,
  campaignListSchema,
  campaignSchema,
  notificationListSchema,
  type Campaign,
} from '@marketing-os/contracts';
import { fixture, type Recorded } from '@marketing-os/connector-meta/testing';
import { runWithContext } from '@marketing-os/core';
import {
  createCampaigns,
  META_PUBLISH_FLAG,
  monthlySpendLimitSetting,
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

const PAGE = 'https://sunrise.example.com/offer';
const { h, meta, newBusiness, connected, newDraft, save, read, setCap, activity, image, leadForm } =
  createCampaignHarness({
    pages: {
      fetch: () =>
        Promise.resolve({
          url: new URL(PAGE),
          status: 200,
          contentType: 'text/html',
          body: Buffer.from(''),
        }),
    },
  });
afterAll(() => h.close());

type Made = 'campaign' | 'ad_set' | 'creative' | 'ad';
const MADE: Made[] = ['campaign', 'ad_set', 'creative', 'ad'];
/** Meta's IDs in the recorded answers: new ones for every campaign (`newIds`). */
const IDS: Record<Made, string> = { campaign: '', ad_set: '', creative: '', ad: '' };
const EDGE: Record<Made, string> = {
  campaign: `act_${ACCOUNT}/campaigns`,
  ad_set: `act_${ACCOUNT}/adsets`,
  creative: `act_${ACCOUNT}/adcreatives`,
  ad: `act_${ACCOUNT}/ads`,
};
/** Where a create whose result is unknown is looked for. */
const listOf = (step: Made) =>
  ({
    campaign: EDGE.campaign,
    ad_set: `${IDS.campaign}/adsets`,
    creative: EDGE.creative,
    ad: `${IDS.ad_set}/ads`,
  })[step];
const FIXTURES: Record<Made, string> = {
  campaign: 'campaign-created',
  ad_set: 'ad-set-created',
  creative: 'ad-creative-created',
  ad: 'ad-created',
};
const created = (step: Made): Recorded => {
  const recorded = fixture(FIXTURES[step]);
  return { ...recorded, body: { ...(recorded.body as object), id: IDS[step] } };
};
let META: Routes = {};
let campaigns = 0;
/** What Meta answers from here on: it makes everything asked of it, with IDs not used before. */
function newIds(): void {
  campaigns += 1;
  MADE.forEach((step, i) => {
    IDS[step] = `1202100000${String(campaigns).padStart(4, '0')}${String(i + 1)}0001`;
  });
  META = {
    ...TARGETING,
    [`act_${ACCOUNT}`]: fixture('ad-account-active'),
    // Day 20: the last checks ask what the ad account spent this month.
    [`act_${ACCOUNT}/insights`]: fixture('list-empty'),
    [`POST act_${ACCOUNT}/adimages`]: fixture('ad-image-uploaded'),
    ...Object.fromEntries(MADE.map((step) => [`POST ${EDGE[step]}`, created(step)])),
    ...Object.fromEntries(MADE.map((step) => [`POST ${IDS[step]}`, fixture('object-changed')])),
    ...Object.fromEntries(MADE.map((step) => [`DELETE ${IDS[step]}`, fixture('object-changed')])),
    [IDS.ad]: fixture('ad-in-review'),
  };
  meta.setRoutes(META);
}
const noPayment: Routes = {
  [`act_${ACCOUNT}`]: {
    ...fixture('ad-account-active'),
    body: { ...(fixture('ad-account-active').body as object), funding_source: undefined },
  },
};
const refused = fixture('error-invalid-parameter');
const down = fixture('error-server');

let b: Awaited<ReturnType<typeof connected>>;
let other: Business;
let formId: string;
let imageId: string;

async function flag(on: Business, enabled: boolean): Promise<void> {
  const db = h.database.forBusiness(on.id);
  const { count } = await db.featureFlag.updateMany({
    where: { key: META_PUBLISH_FLAG },
    data: { enabled },
  });
  if (count === 0) {
    await db.featureFlag.create({ data: { businessId: on.id, key: META_PUBLISH_FLAG, enabled } });
  }
}
async function cap(amountMinor: number): Promise<void> {
  await h.database.forBusiness(b.id).businessSetting.updateMany({
    where: { key: monthlySpendLimitSetting(ACCOUNT) },
    data: { value: { amountMinor, currency: 'INR' } },
  });
}
async function addPixel(): Promise<void> {
  const db = h.database.forBusiness(b.id);
  const connection = await db.connectedAccount.findFirst({ where: { provider: 'meta' } });
  if (connection === null) throw new Error('connection missing');
  await db.connectedAsset.create({
    data: {
      businessId: b.id,
      connectedAccountId: connection.id,
      kind: 'pixel',
      externalId: '4001001001',
      name: 'Pixel',
      selected: true,
      details: { lastEventAt: h.clock.now.toISOString(), adAccountExternalIds: [ACCOUNT] },
      checkedAt: new Date(),
    },
  });
}

// Whole publishes, several in one test: 2 to 4 s alone, but more than the default 15 s now and then when
// every test file runs at once on a slow disk.
vi.setConfig({ testTimeout: 60_000 });

beforeAll(async () => {
  b = await connected();
  other = await newBusiness();
  await setCap(b, 1_000_000_000);
  await addPixel();
  formId = await leadForm(b);
  imageId = await image(b);
}, 60_000);
beforeEach(async () => {
  // The daily checks of the connection are not this file's: its clock moves by days. Nor is what an
  // earlier test left in the queue.
  await h.database.forBusiness(b.id).outboxEvent.updateMany({
    where: { sentAt: null },
    data: { sentAt: new Date() },
  });
  meta.publishing.platformEnabled = true;
  meta.publishing.aiPaused = false;
  meta.slept.length = 0;
  newIds();
  await flag(b, true);
  await cap(1_000_000_000);
});

/** A draft that passes the checklist, its image at Meta already. */
async function ready(more: { ad_set?: object; leads?: object; ad?: object } = {}) {
  const draft = await newDraft(b);
  await save(b, draft, 'campaign', CAMPAIGN);
  await save(b, draft, 'ad_set', {
    locations: [CHENNAI],
    budget: inr(50_000),
    ...more.ad_set,
  });
  await save(b, draft, 'ad', {
    format: 'single_image',
    cards: [{ mediaId: imageId }],
    primaryText: 'Book your free dental check-up this week.',
    headline: 'Free dental check-up',
    callToAction: 'sign_up',
    ...more.ad,
  });
  const done = await save(b, draft, 'lead_collection', {
    method: 'instant_form',
    leadFormId: formId,
    ...more.leads,
  });
  expect(done.checklist?.items.filter((i) => i.status === 'fail')).toEqual([]);
  expect(done.checklist?.canSubmit).toBe(true);
  await h.deliverEmails();
  // From here on `requests()` holds only what publishing asks.
  meta.setRoutes(META);
  return done;
}
/** With the version the draft has now, as a screen that was just opened sends it, unless `body` names another. */
const submitting = async (draft: { id: string }, as: TestUser = b.owner, body: object = {}) =>
  b.call(
    'post',
    `/campaign-drafts/${draft.id}/submit`,
    { version: (await read(b, draft)).version, ...body },
    as,
  );
async function submit(draft: { id: string }, as?: TestUser, body?: object): Promise<Campaign> {
  const res = await submitting(draft, as, body);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return campaignSchema.parse(res.body);
}
async function get(c: { id: string }): Promise<Campaign> {
  const res = await b.call('get', `/campaigns/${c.id}`, undefined, b.viewer);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return campaignSchema.parse(res.body);
}
const act = (c: { id: string }, action: string, as: TestUser = b.owner) =>
  b.call('post', `/campaigns/${c.id}/${action}`, undefined, as);
/** Submits as the Owner and runs the job. */
async function publish(draft: { id: string }): Promise<Campaign> {
  const campaign = await submit(draft);
  await h.deliverEmails();
  return get(campaign);
}
const posts = () =>
  meta
    .requests()
    .filter((r) => r.method !== 'GET')
    .map((r) => ({
      what: `${r.method} ${r.url.pathname.replace(/^\/v\d+\.\d+\//, '')}`,
      form: Object.fromEntries(r.form ?? []),
    }));
const createsOf = (step: Made) => posts().filter((p) => p.what === `POST ${EDGE[step]}`);
const switchedOn = () => posts().filter((p) => p.form.status === 'ACTIVE');
const doneSteps = (c: Campaign) => c.progress.filter((p) => p.status === 'done').map((p) => p.step);

describe('submitting', () => {
  it('Owner: approves it themselves, makes everything paused, then switches on ad, ad set, campaign', async () => {
    const draft = await ready();
    const submitted = await submit(draft, b.owner, { reason: 'New season' });
    expect(submitted).toMatchObject({
      status: 'publishing',
      inProgress: true,
      selfApproved: true,
      approval: null,
      approvedBy: { name: b.owner.name },
      requestedBy: { type: 'user', name: b.owner.name },
      reason: 'New season',
      budget: inr(50_000),
      problem: null,
      actions: { retry: false, deleteCreated: false, recheckPayment: false },
    });
    expect(meta.requests()).toEqual([]);
    expect(await read(b, draft)).toMatchObject({ status: 'submitted', campaignId: submitted.id });

    await h.deliverEmails();
    expect(posts().map((p) => [p.what, p.form.status])).toEqual([
      [`POST ${EDGE.campaign}`, 'PAUSED'],
      [`POST ${EDGE.ad_set}`, 'PAUSED'],
      [`POST ${EDGE.creative}`, undefined],
      [`POST ${EDGE.ad}`, 'PAUSED'],
      [`POST ${IDS.ad}`, 'ACTIVE'],
      [`POST ${IDS.ad_set}`, 'ACTIVE'],
      [`POST ${IDS.campaign}`, 'ACTIVE'],
    ]);
    const [campaign, adSet, creative] = posts().map((p) => p.form);
    const mark = `[MOS-${submitted.id.replaceAll('-', '').slice(-12)}]`;
    expect(campaign).toEqual({
      name: `${CAMPAIGN.name} ${mark}`,
      objective: 'OUTCOME_LEADS',
      special_ad_categories: '["NONE"]',
      status: 'PAUSED',
      ...(submitted.budgetLevel === 'campaign'
        ? { daily_budget: '50000', bid_strategy: 'LOWEST_COST_WITHOUT_CAP' }
        : { is_adset_budget_sharing_enabled: 'false' }),
    });
    expect(adSet).toMatchObject({
      campaign_id: IDS.campaign,
      billing_event: 'IMPRESSIONS',
      optimization_goal: 'LEAD_GENERATION',
      destination_type: 'ON_AD',
      promoted_object: '{"page_id":"2001001001"}',
    });
    expect(JSON.parse(adSet?.targeting ?? '')).toMatchObject({
      geo_locations: { cities: [{ key: '1023191' }] },
      targeting_automation: { advantage_audience: 0 },
    });
    expect(JSON.parse(creative?.object_story_spec ?? '')).toMatchObject({
      page_id: '2001001001',
      link_data: { link: 'https://fb.me/', call_to_action: { type: 'SIGN_UP' } },
    });

    const live = await get(submitted);
    expect(live).toMatchObject({
      status: 'active',
      inProgress: false,
      delivery: { status: 'in_review' },
      meta: {
        campaignId: IDS.campaign,
        adSetId: IDS.ad_set,
        creativeId: IDS.creative,
        adId: IDS.ad,
      },
      actions: { retry: false, deleteCreated: false },
    });
    expect(doneSteps(live)).toHaveLength(6);
    const [approved] = await activity(b, 'campaign.publish_approved');
    expect(approved?.metadata).toMatchObject({ selfApproved: true });
    expect((await activity(b, 'campaign.activated'))[0]?.entity?.id).toBe(submitted.id);

    // Again, and again after it runs: the same campaign, nothing new at Meta.
    meta.setRoutes({});
    expect((await submit(draft)).id).toBe(submitted.id);
    await h.deliverEmails();
    expect(meta.requests()).toEqual([]);
  });

  it('two submits at once make one campaign', async () => {
    const draft = await ready();
    const both = await Promise.all([submit(draft), submit(draft)]);
    expect(both[0].id).toBe(both[1].id);
    await h.deliverEmails();
    expect(createsOf('campaign')).toHaveLength(1);
    expect(switchedOn()).toHaveLength(3);
  });

  it('Editor: waits for approval, nothing goes to Meta; approving twice publishes once', async () => {
    const draft = await ready();
    const waiting = await submit(draft, b.editor, { reason: 'Please check' });
    expect(waiting).toMatchObject({
      status: 'waiting_for_approval',
      selfApproved: false,
      approvedBy: null,
      approval: { status: 'pending' },
    });
    await h.deliverEmails();
    expect(meta.requests()).toEqual([]);
    const path = `/approvals/${waiting.approval?.id ?? ''}`;
    const approval = approvalSchema.parse((await b.call('get', path, undefined, b.owner)).body);
    expect(approval.title).toBe(`Publish campaign: ${CAMPAIGN.name}`);
    expect(approval.details).toContainEqual({ label: 'Budget', value: '₹500 a day' });
    expectError(await b.call('post', `${path}/approve`, {}, b.editor), 403, 'FORBIDDEN');

    const answers = await Promise.all([
      b.call('post', `${path}/approve`, {}, b.owner),
      b.call('post', `${path}/approve`, {}, b.owner),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    await h.deliverEmails();
    await h.deliverEmails();
    expect(createsOf('campaign')).toHaveLength(1);
    expect(await get(waiting)).toMatchObject({
      status: 'active',
      selfApproved: false,
      approvedBy: { name: b.owner.name },
      approval: { status: 'approved' },
      requestedBy: { name: b.editor.name },
    });
  });

  it.each(['reject', 'cancel', 'expire'])(
    '%s: not published, and the draft opens again',
    async (how) => {
      const draft = await ready();
      const waiting = await submit(draft, b.editor);
      const path = `/approvals/${waiting.approval?.id ?? ''}`;
      const before = h.clock.now;
      if (how === 'expire') {
        h.clock.now = new Date(before.getTime() + 100 * 3_600_000);
        await h.deliverEmails();
        h.clock.now = before;
      } else {
        const res = await b.call('post', `${path}/${how}`, { note: 'Not now' }, b.owner);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
      }
      expect(await get(waiting)).toMatchObject({
        status: 'not_approved',
        actions: { retry: false, deleteCreated: false, recheckPayment: false },
      });
      expect(await read(b, draft)).toMatchObject({ status: 'draft', campaignId: null });
      expect(meta.requests().filter((r) => r.method !== 'GET')).toEqual([]);
      const again = await submit(draft, b.editor);
      expect(again.id).not.toBe(waiting.id);
      await b.call('post', `/approvals/${again.approval?.id ?? ''}/cancel`, {}, b.editor);
    },
  );

  it('refuses what is not ready, over the limit, or in another version, and starts nothing', async () => {
    const empty = await newDraft(b);
    const notReady = await submitting(empty);
    expectError(notReady, 409, 'CONFLICT', 'checklist_not_ready');
    const { items } = (notReady.body as { error: { details: { items: { key: string }[] } } }).error
      .details;
    expect(items.map((i) => i.key)).toContain('steps_complete');

    const draft = await ready();
    await cap(1_000);
    expectError(await submitting(draft), 409, 'CONFLICT', 'monthly_spend_limit_exceeded');
    await cap(1_000_000_000);
    await h.database
      .forBusiness(b.id)
      .campaignDraft.update({ where: { id: draft.id }, data: { adAccountCurrency: 'HUF' } });
    expectError(await submitting(draft), 409, 'CONFLICT', 'currency_not_supported');
    expect((await read(b, draft)).status).toBe('draft');
    expect(posts()).toEqual([]);
  });

  it('submits the version that was on the screen, and no other (day 21, D31)', async () => {
    const draft = await ready();
    const { version } = draft;
    // A new look at the same data is no change.
    const checked = await b.call('post', `/campaign-drafts/${draft.id}/checklist`);
    expect((checked.body as { version: number }).version).toBe(version);
    const saved = await save(b, draft, 'campaign', { name: 'Free check-up, new name' });
    expect(saved.version).toBe(version + 1);
    expectError(await submitting(draft, b.owner, { version }), 409, 'CONFLICT', 'draft_changed');
    expect((await read(b, draft)).status).toBe('draft');
    expectError(await submitting(draft, b.owner, { version: 0 }), 400, 'VALIDATION_ERROR');
    // Required since day 23: without it nobody can tell what was on the screen.
    for (const body of [undefined, {}, { reason: 'New season' }]) {
      const without = await b.call('post', `/campaign-drafts/${draft.id}/submit`, body, b.owner);
      expectError(without, 400, 'VALIDATION_ERROR');
    }
    expect((await read(b, draft)).status).toBe('draft');
    const waiting = await submit(draft, b.editor, { version: version + 1 });
    expect((await submit(draft, b.editor, { version: version + 1 })).id).toBe(waiting.id);
    await b.call('post', `/approvals/${waiting.approval?.id ?? ''}/cancel`, {}, b.editor);
    // Open again: what was on the screen before is old.
    expect((await read(b, draft)).version).toBe(version + 2);
  });

  it.each([
    [
      'the draft',
      (id: string) =>
        h.database
          .forBusiness(b.id)
          .campaignDraft.update({ where: { id }, data: { contentVersion: { increment: 1 } } }),
    ],
    [
      'what it would publish',
      async () => {
        // The same form, now at another ID at Facebook.
        const db = h.database.forBusiness(b.id);
        const metaFormId = `99${String(Date.now())}`;
        await db.leadForm.update({ where: { id: formId }, data: { metaFormId } });
      },
    ],
  ])(
    '%s changed while it waited: closed as stale, and the draft opens again',
    async (_, change) => {
      const draft = await ready();
      const waiting = await submit(draft, b.editor);
      const path = `/approvals/${waiting.approval?.id ?? ''}`;
      await change(draft.id);
      expectError(
        await b.call('post', `${path}/approve`, {}, b.owner),
        409,
        'CONFLICT',
        'draft_changed',
      );
      await h.deliverEmails();
      expect(posts()).toEqual([]);
      const closed = approvalSchema.parse((await b.call('get', path)).body);
      expect(closed).toMatchObject({
        status: 'cancelled',
        stale: true,
        decidedBy: null,
        jobId: null,
      });
      expect((await get(waiting)).status).toBe('not_approved');
      expect((await read(b, draft)).status).toBe('draft');
      const { data } = notificationListSchema.parse(
        (await b.call('get', '/notifications?limit=20', undefined, b.editor)).body,
      );
      expect(data[0]).toMatchObject({
        type: 'approval.decided',
        title: 'Please review and submit again',
      });
      // Submitted again as it is now, it can be approved.
      const again = await submit(draft, b.editor);
      const approved = await b.call(
        'post',
        `/approvals/${again.approval?.id ?? ''}/approve`,
        {},
        b.owner,
      );
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
      expect(approvalSchema.parse(approved.body).stale).toBe(false);
      await h.deliverEmails();
    },
  );

  it('checks role, input and business', async () => {
    const draft = await ready();
    expectError(await submitting(draft, b.viewer), 403, 'FORBIDDEN');
    expectError(await submitting(draft, b.owner, { reason: 5 }), 400, 'VALIDATION_ERROR');
    expectError(await submitting(draft, b.owner, { publish: true }), 400, 'VALIDATION_ERROR');
    const theirs = await other.call(
      'post',
      `/campaign-drafts/${draft.id}/submit`,
      { version: draft.version },
      other.owner,
    );
    expectError(theirs, 404, 'NOT_FOUND');
    const campaign = await submit(draft, b.editor);
    for (const [method, path] of [
      ['get', ''],
      ['post', '/retry'],
      ['post', '/delete-created'],
      ['post', '/recheck-payment'],
    ] as const) {
      const at = `/campaigns/${campaign.id}${path}`;
      expectError(await other.call(method, at, undefined, other.owner), 404, 'NOT_FOUND');
      if (method === 'post') {
        expectError(await b.call(method, at, undefined, b.viewer), 403, 'FORBIDDEN');
        expectError(
          await b.call(method, at, undefined, b.owner),
          409,
          'CONFLICT',
          'campaign_state',
        );
      }
    }
    const list = campaignListSchema.parse(
      (await b.call('get', '/campaigns?status=waiting_for_approval', undefined, b.viewer)).body,
    );
    expect(list.data.map((c) => c.id)).toContain(campaign.id);
    expect((await other.call('get', '/campaigns')).body).toEqual({
      data: [],
      nextCursor: null,
      warnings: [],
    });
    expectError(await b.call('get', '/campaigns?status=nope'), 400, 'VALIDATION_ERROR');
  });
});

describe('the two switches', () => {
  it.each([
    ['both off', false, false],
    ['only the platform on', true, false],
    ['only the business on', false, true],
  ])(
    '%s: stops after approval, nothing at all is sent to Meta',
    async (_name, platform, business) => {
      const draft = await ready();
      meta.publishing.platformEnabled = platform;
      await flag(b, business);
      const stopped = await publish(draft);
      expect(meta.requests()).toEqual([]);
      expect(stopped).toMatchObject({
        status: 'publishing_off',
        statusText: 'Publishing is switched off for this workspace.',
        problem: { step: 'images', code: 'publishing_switched_off' },
        actions: { retry: true, deleteCreated: true },
      });
    },
  );

  it('switched on later: retry publishes it', async () => {
    const draft = await ready();
    meta.publishing.platformEnabled = false;
    const stopped = await publish(draft);
    meta.publishing.platformEnabled = true;
    expect((await act(stopped, 'retry')).status).toBe(202);
    await h.deliverEmails();
    expect((await get(stopped)).status).toBe('active');
  });
});

describe('a publish that fails halfway', () => {
  it.each(MADE)(
    'fails at %s: keeps what is there, paused; retry goes on without duplicates',
    async (step) => {
      const draft = await ready();
      meta.setRoutes({ ...META, [`POST ${EDGE[step]}`]: [refused, created(step)] });
      const failed = await publish(draft);
      const before = MADE.slice(0, MADE.indexOf(step));
      expect(failed).toMatchObject({
        status: 'failed',
        problem: { step, code: 'meta_refused' },
        actions: { retry: true, deleteCreated: true },
      });
      expect(failed.problem?.message).toContain('100 / 1487390');
      expect(JSON.stringify(failed)).not.toContain('(recorded)');
      expect(doneSteps(failed)).toEqual(['images', ...before]);
      expect(switchedOn()).toEqual([]);
      const notes = await b.call('get', '/notifications?limit=5', undefined, b.owner);
      expect(
        (notes.body as { data: { type: string; entity: { id: string } }[] }).data,
      ).toContainEqual(
        expect.objectContaining({
          type: 'campaign.needs_attention',
          entity: { type: 'campaign', id: failed.id },
        }),
      );

      // Two clicks: one goes on, the other gets the same campaign.
      const clicks = await Promise.all([act(failed, 'retry', b.editor), act(failed, 'retry')]);
      expect(clicks.map((r) => r.status)).toEqual([202, 202]);
      await h.deliverEmails();
      expect((await get(failed)).status).toBe('active');
      for (const made of MADE) expect(createsOf(made), made).toHaveLength(made === step ? 2 : 1);
      // Refused is a clear answer: nothing had to be looked for.
      expect(meta.slept).toEqual([]);
      expect(switchedOn()).toHaveLength(3);
    },
  );

  it.each(MADE)('no answer at %s: looks first, and takes what Meta did make', async (step) => {
    const draft = await ready();
    meta.setRoutes({ ...META, [`POST ${EDGE[step]}`]: down });
    const failed = await publish(draft);
    expect(failed.problem).toMatchObject({ step, code: 'meta_unavailable' });
    const name = createsOf(step)[0]?.form.name;
    expect(name).toMatch(/\[MOS-[0-9a-f]{12}\]$/);
    meta.setRoutes({
      ...META,
      [listOf(step)]: { status: 200, body: { data: [{ id: IDS[step], name }], paging: {} } },
    });
    await act(failed, 'retry');
    await h.deliverEmails();
    expect(createsOf(step)).toEqual([]);
    const live = await get(failed);
    expect(live.status).toBe('active');
    expect(Object.values(live.meta)).toEqual(Object.values(IDS));
    const steps = await activity(b, 'campaign.step_created');
    expect(
      steps.find((a) => a.entity?.id === failed.id && a.metadata.step === step)?.metadata,
    ).toMatchObject({ found: true, metaObjectId: IDS[step] });
  });

  it('no answer, and Meta did not make it: made once more, only after looking', async () => {
    const draft = await ready();
    meta.setRoutes({
      ...META,
      [`POST ${EDGE.campaign}`]: [down, created('campaign')],
      [listOf('campaign')]: fixture('list-empty'),
    });
    const campaign = await submit(draft);
    // The queue tries again by itself: the first run ends with "try later".
    await expect(h.deliverEmails(5)).rejects.toThrow();
    expect(await get(campaign)).toMatchObject({ status: 'publishing', problem: null });
    await h.deliverEmails(5);
    expect((await get(campaign)).status).toBe('active');
    const asked = meta
      .requests()
      .map((r) => `${r.method} ${r.url.pathname.replace(/^\/v\d+\.\d+\//, '')}`)
      .filter((what) => what.endsWith('/campaigns'));
    expect(asked).toEqual([
      `POST ${EDGE.campaign}`,
      `GET ${EDGE.campaign}`,
      `POST ${EDGE.campaign}`,
    ]);
    // Long enough for Meta's lists to show it.
    expect(meta.slept.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThan(15_000);
  });

  it('looking fails as well: nothing is made on a guess', async () => {
    const draft = await ready();
    meta.setRoutes({ ...META, [`POST ${EDGE.ad}`]: down, [listOf('ad')]: down });
    const failed = await publish(draft);
    await act(failed, 'retry');
    await h.deliverEmails();
    expect(await get(failed)).toMatchObject({ status: 'failed', problem: { step: 'ad' } });
    expect(createsOf('ad')).toHaveLength(1);
  });

  /** Switched on, no answer, and no answer to the pause either: it may be running. */
  async function perhapsOn(): Promise<Campaign> {
    const draft = await ready();
    meta.setRoutes({ ...META, [`POST ${IDS.campaign}`]: down });
    const failed = await publish(draft);
    expect(failed).toMatchObject({ status: 'failed', problem: { step: 'activate' } });
    return failed;
  }

  it('no answer when the campaign is switched on: all paused again to be sure, and retry finishes', async () => {
    const failed = await perhapsOn();
    const paused = posts().filter((p) => p.form.status === 'PAUSED' && !p.what.includes('act_'));
    expect([...new Set(paused.map((p) => p.what))]).toEqual([
      `POST ${IDS.campaign}`,
      `POST ${IDS.ad_set}`,
      `POST ${IDS.ad}`,
    ]);
    expect(failed.problem?.nextStep).toContain('Check in Ads Manager');
    // It may be on: not something to delete here.
    expect(failed.actions).toMatchObject({ retry: true, deleteCreated: false });
    expectError(await act(failed, 'delete-created'), 409, 'CONFLICT', 'campaign_state');
    meta.setRoutes(META);
    await act(failed, 'retry');
    await h.deliverEmails();
    expect((await get(failed)).status).toBe('active');
    expect(switchedOn().map((p) => p.what)).toEqual([
      `POST ${IDS.ad}`,
      `POST ${IDS.ad_set}`,
      `POST ${IDS.campaign}`,
    ]);
  });

  it('a retry days later checks everything again, also when the campaign may be on already', async () => {
    const failed = await perhapsOn();
    meta.setRoutes(META);
    const before = h.clock.now;
    h.clock.now = new Date(before.getTime() + 5 * 86_400_000);
    try {
      // The limit was lowered meanwhile: refused at the click.
      await cap(100_000);
      const click = await act(failed, 'retry', b.editor);
      expectError(click, 409, 'CONFLICT', 'monthly_spend_limit_exceeded');
      expect(posts()).toEqual([]);

      // Lowered between the click and the work: stopped there, and switched off again to be sure.
      await cap(1_000_000_000);
      expect((await act(failed, 'retry', b.editor)).status).toBe(202);
      await cap(100_000);
      await h.deliverEmails();
      const blocked = await get(failed);
      expect(blocked).toMatchObject({ status: 'blocked', problem: { code: 'spend_limit' } });
      expect(switchedOn()).toEqual([]);
      expect(posts()).toEqual([{ what: `POST ${IDS.campaign}`, form: { status: 'PAUSED' } }]);
      expect(blocked.actions.deleteCreated).toBe(true);

      await cap(1_000_000_000);
      meta.setRoutes({ ...META, ...noPayment });
      await act(failed, 'retry', b.editor);
      await h.deliverEmails();
      expect((await get(failed)).status).toBe('needs_payment_method');
      await h.database
        .forBusiness(b.id)
        .leadForm.update({ where: { id: formId }, data: { status: 'archived' } });
      meta.setRoutes(META);
      await act(failed, 'retry', b.editor);
      await h.deliverEmails();
      expect((await get(failed)).problem?.code).toBe('checklist_not_ready');
      expect(switchedOn()).toEqual([]);
    } finally {
      h.clock.now = before;
      await h.database
        .forBusiness(b.id)
        .leadForm.update({ where: { id: formId }, data: { status: 'active' } });
    }
  });

  it('partly or fully switched on: cannot be deleted here', async () => {
    const live = await publish(await ready());
    expectError(await act(live, 'delete-created'), 409, 'CONFLICT', 'campaign_state');
    newIds();
    const failed = await perhapsOn();
    const db = h.database.forBusiness(b.id);
    await db.campaign.update({ where: { id: failed.id }, data: { metaState: 'paused' } });
    await db.ad.updateMany({ where: { metaAdId: IDS.ad }, data: { metaState: 'active' } });
    meta.setRoutes(META);
    expectError(await act(failed, 'delete-created'), 409, 'CONFLICT', 'campaign_state');
    expect(posts()).toEqual([]);
  });

  it('another run still holds the campaign: a second look later, no work twice', async () => {
    const campaign = await submit(await ready());
    const db = h.database.forBusiness(b.id);
    const until = new Date(h.clock.now.getTime() + 60_000);
    await db.campaign.update({ where: { id: campaign.id }, data: { leaseUntil: until } });
    await h.deliverEmails();
    expect(meta.requests()).toEqual([]);
    const before = h.clock.now;
    h.clock.now = new Date(until.getTime() + 10_000);
    await h.deliverEmails();
    h.clock.now = before;
    expect((await get(campaign)).status).toBe('active');
    expect(createsOf('campaign')).toHaveLength(1);
  });

  it('waits for an image on its way, and stops at one Facebook refuses', async () => {
    const mine = await image(b, {}, 'late image');
    const draft = await newDraft(b);
    await save(b, draft, 'campaign', CAMPAIGN);
    await save(b, draft, 'ad_set', { locations: [CHENNAI], budget: inr(50_000) });
    await save(b, draft, 'lead_collection', { method: 'instant_form', leadFormId: formId });
    await save(b, draft, 'ad', {
      format: 'single_image',
      cards: [{ mediaId: mine }],
      primaryText: 'Book now.',
      headline: 'Free check-up',
      callToAction: 'sign_up',
    });
    // Its upload job never ran; the publish sends the image itself, first.
    const db = h.database.forBusiness(b.id);
    await db.outboxEvent.updateMany({
      where: { jobName: 'meta.ad_images_send', sentAt: null },
      data: { sentAt: new Date() },
    });
    meta.setRoutes({ ...META, [`POST act_${ACCOUNT}/adimages`]: down });
    const campaign = await submit(draft);
    await expect(h.deliverEmails(5)).rejects.toThrow();
    expect(await get(campaign)).toMatchObject({ status: 'waiting_for_images', inProgress: true });
    expect(posts().map((p) => p.what)).toEqual([`POST act_${ACCOUNT}/adimages`]);
    meta.setRoutes({ ...META, [`POST act_${ACCOUNT}/adimages`]: fixture('error-image-refused') });
    await h.deliverEmails(5);
    expect(await get(campaign)).toMatchObject({
      status: 'failed',
      problem: { step: 'images', code: 'image_refused' },
    });
    expect(createsOf('campaign')).toEqual([]);
  });
});

describe('deleting what was made', () => {
  it('deletes at Meta through the gateway, is logged, and opens the draft again', async () => {
    const draft = await ready();
    meta.setRoutes({ ...META, [`POST ${EDGE.ad}`]: refused });
    const failed = await publish(draft);
    const res = await act(failed, 'delete-created', b.editor);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(campaignSchema.parse(res.body).status).toBe('deleting');
    await h.deliverEmails();
    expect(
      posts()
        .filter((p) => p.what.startsWith('DELETE'))
        .map((p) => p.what),
    ).toEqual([`DELETE ${IDS.campaign}`, `DELETE ${IDS.creative}`]);
    expect(await get(failed)).toMatchObject({
      status: 'deleted',
      actions: { retry: false, deleteCreated: false },
    });
    expect((await read(b, draft)).status).toBe('draft');
    const logged = await activity(b, 'action.queued');
    expect(logged.some((a) => a.metadata.actionType === 'meta.campaign.delete_created')).toBe(true);
    expect((await activity(b, 'campaign.deleted'))[0]?.metadata).toMatchObject({ deleted: 3 });
    newIds();
    expect((await submit(draft)).id).not.toBe(failed.id);
    await h.deliverEmails();
  });

  it('a create we never heard back from is looked for, so nothing stays behind', async () => {
    const draft = await ready();
    meta.setRoutes({ ...META, [`POST ${EDGE.campaign}`]: down });
    const failed = await publish(draft);
    const name = createsOf('campaign')[0]?.form.name;
    meta.setRoutes({
      ...META,
      [listOf('campaign')]: {
        status: 200,
        body: { data: [{ id: IDS.campaign, name }], paging: {} },
      },
    });
    await act(failed, 'delete-created');
    await h.deliverEmails();
    expect(posts().map((p) => p.what)).toEqual([`DELETE ${IDS.campaign}`]);
    expect((await get(failed)).status).toBe('deleted');
  });

  it('Meta is down: says so, and only deleting again is offered once something is gone', async () => {
    const draft = await ready();
    meta.setRoutes({ ...META, [`POST ${EDGE.ad}`]: refused });
    const failed = await publish(draft);
    meta.setRoutes({ ...META, [`DELETE ${IDS.creative}`]: down });
    await act(failed, 'delete-created');
    await h.deliverEmails();
    expect(await get(failed)).toMatchObject({
      status: 'failed',
      actions: { retry: false, deleteCreated: true },
    });
    expect((await read(b, draft)).status).toBe('submitted');
    meta.setRoutes(META);
    await act(failed, 'delete-created');
    await h.deliverEmails();
    expect(posts().map((p) => p.what)).toEqual([`DELETE ${IDS.creative}`]);
    expect((await get(failed)).status).toBe('deleted');
  });
});

describe('payment and the last checks', () => {
  it('no payment method: complete, paused, held; recheck looks again and goes on', async () => {
    const draft = await ready();
    meta.setRoutes({ ...META, ...noPayment });
    const held = await publish(draft);
    expect(held).toMatchObject({
      status: 'needs_payment_method',
      problem: { step: 'activate', code: 'no_payment_method' },
      actions: { retry: true, deleteCreated: true, recheckPayment: true },
    });
    expect(doneSteps(held)).toEqual(['images', ...MADE]);
    expect(switchedOn()).toEqual([]);

    const still = await act(held, 'recheck-payment', b.editor);
    expect(still.status).toBe(200);
    expect(campaignSchema.parse(still.body).status).toBe('needs_payment_method');
    meta.setRoutes(META);
    const found = await act(held, 'recheck-payment', b.editor);
    expect(campaignSchema.parse(found.body).status).toBe('publishing');
    await h.deliverEmails();
    expect((await get(held)).status).toBe('active');
    expect(MADE.flatMap(createsOf)).toEqual([]);
    expect(switchedOn()).toHaveLength(3);
    const checks = (await activity(b, 'campaign.payment_rechecked')).map((a) => a.metadata);
    expect(checks.slice(0, 2)).toEqual([{ found: true }, { found: false }]);
  });

  it('the monthly limit was lowered before the job ran: nothing is made, and a retry is refused too', async () => {
    const campaign = await submit(await ready());
    await cap(100_000);
    await h.deliverEmails();
    const stopped = await get(campaign);
    expect(stopped).toMatchObject({
      status: 'failed',
      problem: { step: 'images', code: 'spend_limit' },
    });
    expect(stopped.problem?.message).toContain('monthly limit');
    expect(posts()).toEqual([]);
    expectError(await act(campaign, 'retry'), 409, 'CONFLICT', 'monthly_spend_limit_exceeded');
    await cap(1_000_000_000);
    await act(campaign, 'retry');
    await h.deliverEmails();
    expect((await get(campaign)).status).toBe('active');
  });

  it('the monthly limit is lowered while the campaign is being made: it stays paused (Week 10)', async () => {
    const campaign = await submit(await ready());
    // An Admin lowers the limit at the moment Facebook makes the first part.
    let lowered: Promise<void> | undefined;
    const routes = { ...META };
    Object.defineProperty(routes, `POST ${EDGE.campaign}`, {
      enumerable: true,
      get: () => {
        lowered ??= cap(100_000);
        return created('campaign');
      },
    });
    meta.setRoutes(routes);
    await h.deliverEmails();
    expect(lowered).toBeDefined();
    const stopped = await get(campaign);
    expect(stopped.problem?.code).toBe('spend_limit');
    expect(switchedOn()).toEqual([]);
    // Everything is there once, paused; with room again it is only switched on.
    for (const step of MADE) expect(createsOf(step), step).toHaveLength(1);
    await cap(1_000_000_000);
    meta.setRoutes(META);
    expect((await act(campaign, 'retry')).status).toBe(202);
    await h.deliverEmails();
    expect((await get(campaign)).status).toBe('active');
    expect(MADE.flatMap(createsOf)).toEqual([]);
  });

  it('the checklist no longer passes, or Facebook stopped the ad account: blocked', async () => {
    const campaign = await submit(await ready());
    const form = h.database.forBusiness(b.id).leadForm;
    const disabled = fixture('ad-account-disabled');
    meta.setRoutes({ ...META, [`act_${ACCOUNT}`]: disabled });
    await h.deliverEmails();
    expect(await get(campaign)).toMatchObject({
      status: 'blocked',
      problem: { code: 'ad_account_cannot_run' },
    });
    await form.update({ where: { id: formId }, data: { status: 'archived' } });
    await act(campaign, 'retry');
    await h.deliverEmails();
    expect(await get(campaign)).toMatchObject({
      status: 'blocked',
      problem: { code: 'checklist_not_ready' },
    });
    await form.update({ where: { id: formId }, data: { status: 'active' } });
    expect(switchedOn()).toEqual([]);
    await act(campaign, 'delete-created');
    await h.deliverEmails();
  });
});

it('a landing page gets our UTM tags, keeps its own, and counts leads with the Pixel', async () => {
  const draft = await ready({
    leads: { method: 'landing_page', landingPageUrl: `${PAGE}?ref=a%20b&utm_medium=mine#book` },
  });
  const live = await publish(draft);
  const [ad] = await h.database
    .forBusiness(b.id)
    .ad.findMany({ where: { name: CAMPAIGN.name }, orderBy: { id: 'desc' } });
  const url = `${PAGE}?ref=a%20b&utm_medium=mine&utm_source=facebook&utm_campaign=${live.id}&utm_content=${ad?.id ?? ''}#book`;
  expect(live.destinationUrl).toBe(url);
  const spec = JSON.parse(createsOf('creative')[0]?.form.object_story_spec ?? '') as {
    link_data: { link: string; call_to_action: unknown };
  };
  expect(spec.link_data).toMatchObject({
    link: url,
    call_to_action: { type: 'SIGN_UP', value: { link: url } },
  });
  expect(createsOf('ad_set')[0]?.form).toMatchObject({
    optimization_goal: 'OFFSITE_CONVERSIONS',
    destination_type: 'WEBSITE',
    promoted_object: '{"pixel_id":"4001001001","custom_event_type":"LEAD"}',
  });
});

describe('a campaign the AI asks for', () => {
  const asAi = (work: (service: ReturnType<typeof createCampaigns>) => Promise<Campaign>) =>
    h.database
      .forBusiness(b.id)
      .membership.findFirst({ where: { role: 'editor' } })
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

  it('needs a reason and an approval; both are logged', async () => {
    const draft = await ready();
    const { version } = draft;
    await expect(asAi((s) => s.submit(draft.id, { version }))).rejects.toThrow('needs a reason');
    const waiting = await asAi((s) =>
      s.submit(draft.id, { version, reason: 'Leads fell last week.' }),
    );
    expect(waiting).toMatchObject({
      status: 'waiting_for_approval',
      requestedBy: { type: 'ai' },
      reason: 'Leads fell last week.',
    });
    await b.call('post', `/approvals/${waiting.approval?.id ?? ''}/approve`, {}, b.owner);
    // AI is paused for everyone: built, but not switched on.
    meta.publishing.aiPaused = true;
    await h.deliverEmails();
    expect(await get(waiting)).toMatchObject({ status: 'blocked', problem: { code: 'ai_paused' } });
    expect(switchedOn()).toEqual([]);
    meta.publishing.aiPaused = false;
    await act(waiting, 'retry');
    await h.deliverEmails();
    expect((await get(waiting)).status).toBe('active');
    const [submitted] = await activity(b, 'campaign.submitted');
    expect(submitted).toMatchObject({ actor: { type: 'ai' }, reason: 'Leads fell last week.' });
    expect((await activity(b, 'campaign.publish_approved'))[0]?.metadata).toMatchObject({
      approvalId: waiting.approval?.id,
      approvedByUserId: expect.any(String) as unknown,
    });
  });
});

describe('a start in the future', () => {
  const inDays = (days: number) => {
    const at = new Date(Math.floor(h.clock.now.getTime() / 60_000) * 60_000 + days * 86_400_000);
    // The ad account's timezone is Asia/Kolkata.
    return { at, local: new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 16) };
  };
  const planned = async (more: object = {}) => {
    const start = inDays(3);
    const draft = await ready({ ad_set: { startsAt: start.local, ...more } });
    return { start, campaign: await publish(draft) };
  };
  const task = async (c: Campaign) =>
    (await b.call('get', `/scheduled-tasks/${c.scheduledTaskId ?? ''}`)).body as {
      status: string;
      runAt: string;
      kind: string;
      module: string;
    };
  /** Runs what is due at `at`, as the worker would then. A failed start leaves its row: it is done with. */
  async function at(moment: Date, work: () => Promise<unknown> = () => h.deliverEmails()) {
    const before = h.clock.now;
    h.clock.now = moment;
    try {
      return await work();
    } finally {
      h.clock.now = before;
    }
  }

  it('is built paused, listed in Scheduled Tasks, and switched on at its time', async () => {
    const { start, campaign } = await planned();
    expect(campaign).toMatchObject({ status: 'scheduled', startsAt: start.at.toISOString() });
    expect(createsOf('ad_set')[0]?.form.start_time).toBe(
      `${start.at.toISOString().slice(0, 19)}+0000`,
    );
    expect(switchedOn()).toEqual([]);
    expect(await task(campaign)).toMatchObject({
      status: 'scheduled',
      runAt: start.at.toISOString(),
      kind: 'meta.campaign_start',
      module: 'meta_ads',
    });
    await at(new Date(start.at.getTime() + 60_000));
    expect((await get(campaign)).status).toBe('active');
    expect((await task(campaign)).status).toBe('done');
    expect(switchedOn()).toHaveLength(3);
  });

  it('over the monthly limit at its start: complete, and not switched on', async () => {
    const { start, campaign } = await planned();
    await cap(1_000);
    await expect(at(new Date(start.at.getTime() + 60_000))).rejects.toThrow('CONFLICT');
    const blocked = await get(campaign);
    expect(blocked).toMatchObject({
      status: 'blocked',
      problem: { step: 'activate', code: 'spend_limit' },
      actions: { retry: true, deleteCreated: true },
    });
    expect(doneSteps(blocked)).toEqual(['images', ...MADE]);
    expect(switchedOn()).toEqual([]);
  });

  it('moving it: the Owner at once, an Editor after approval; the campaign moves along', async () => {
    const { campaign } = await planned();
    const path = `/scheduled-tasks/${campaign.scheduledTaskId ?? ''}/reschedule`;
    const later = inDays(5).at.toISOString();
    const moved = await b.call('post', path, { runAt: later }, b.owner);
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await get(campaign)).startsAt).toBe(later);

    const asked = await b.call('post', path, { runAt: inDays(6).at.toISOString() }, b.editor);
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    expect((await get(campaign)).startsAt).toBe(later);
    const { pendingChange } = asked.body as { pendingChange: { approvalId: string } };
    await b.call('post', `/approvals/${pendingChange.approvalId}/approve`, {}, b.owner);
    await h.deliverEmails();
    expect((await get(campaign)).startsAt).toBe(inDays(6).at.toISOString());
    await act(campaign, 'delete-created');
    await h.deliverEmails();
    expect((await task(campaign)).status).toBe('cancelled');
    expect((await get(campaign)).status).toBe('deleted');
  });

  it('moving it past the end or over the limit is refused', async () => {
    const { campaign } = await planned({ endsAt: inDays(10).local });
    const path = `/scheduled-tasks/${campaign.scheduledTaskId ?? ''}/reschedule`;
    const move = (days: number) =>
      b.call('post', path, { runAt: inDays(days).at.toISOString() }, b.owner);
    expectError(await move(11), 409, 'CONFLICT', 'start_after_end');
    expectError(await move(9.5), 409, 'CONFLICT', 'start_after_end');
    await cap(1_000);
    expectError(await move(4), 409, 'CONFLICT', 'monthly_spend_limit_exceeded');
    await cap(1_000_000_000);
    await act(campaign, 'delete-created');
    await h.deliverEmails();
  });

  it('run now: starts at once, and tells Meta the earlier start', async () => {
    const { campaign } = await planned();
    const res = await b.call(
      'post',
      `/scheduled-tasks/${campaign.scheduledTaskId ?? ''}/run-now`,
      {},
      b.owner,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await h.deliverEmails();
    expect((await get(campaign)).status).toBe('active');
    expect(posts().map((p) => p.form.start_time)).toContain(
      `${h.clock.now.toISOString().slice(0, 19)}+0000`,
    );
  });

  it('"Pause all" holds the start too: nothing starts it but an Owner’s resume (day 21, D31)', async () => {
    const { start, campaign } = await planned();
    const all = await b.call('post', '/campaigns/pause-all', {}, b.owner);
    expect(all.status, JSON.stringify(all.body)).toBe(202);
    await h.deliverEmails();
    expect(await get(campaign)).toMatchObject({
      status: 'scheduled',
      hold: { kind: 'pause_all' },
      actions: { retry: false, resume: true, deleteCreated: true },
    });
    const path = `/scheduled-tasks/${campaign.scheduledTaskId ?? ''}`;
    for (const action of ['resume', 'run-now']) {
      expectError(
        await b.call('post', `${path}/${action}`, {}, b.owner),
        409,
        'CONFLICT',
        'campaign_on_hold',
      );
    }
    // Moved, it is still on hold, and nothing starts at the new time.
    const later = inDays(4).at;
    const moved = await b.call(
      'post',
      `${path}/reschedule`,
      { runAt: later.toISOString() },
      b.owner,
    );
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    // The run it had before is refused.
    await expect(at(new Date(later.getTime() + 60_000))).rejects.toThrow('task_not_current');
    await h.database.forBusiness(b.id).outboxEvent.updateMany({
      where: { sentAt: null },
      data: { sentAt: new Date() },
    });
    expect(await get(campaign)).toMatchObject({ status: 'scheduled', hold: { kind: 'pause_all' } });
    expect(switchedOn()).toEqual([]);

    expectError(await act(campaign, 'resume', b.editor), 409, 'CONFLICT', 'campaign_on_hold');
    const lifted = await act(campaign, 'resume');
    expect(lifted.status, JSON.stringify(lifted.body)).toBe(202);
    await h.deliverEmails();
    const planned2 = await get(campaign);
    expect(planned2).toMatchObject({ status: 'scheduled', hold: null });
    expect(planned2.scheduledTaskId).not.toBe(campaign.scheduledTaskId);
    expect((await task(campaign)).status).toBe('cancelled');
    expect(planned2.startsAt).toBe(later.toISOString());
    expect(start.at < later).toBe(true);
    expect(MADE.flatMap(createsOf)).toHaveLength(4);
    await at(new Date(later.getTime() + 60_000));
    expect((await get(campaign)).status).toBe('active');
  });

  describe('stopped in Scheduled Tasks (D48)', () => {
    let admin: TestUser;
    beforeAll(async () => {
      admin = h.user('stopped-start-admin');
      await h.addMember(b.id, b.owner, admin, 'admin');
    });
    const on = (c: Campaign, action: string, as = b.owner) =>
      b.call('post', `/scheduled-tasks/${c.scheduledTaskId ?? ''}/${action}`, {}, as);
    const done = async (res: ReturnType<typeof on>, status = 200) => {
      const answer = await res;
      expect(answer.status, JSON.stringify(answer.body)).toBe(status);
    };
    const heldFor = async (c: Campaign) => {
      for (const action of ['resume', 'run-now']) {
        expectError(await on(c, action, b.editor), 409, 'CONFLICT', 'campaign_on_hold');
      }
      expectError(await act(c, 'resume', b.editor), 409, 'CONFLICT', 'campaign_on_hold');
      expectError(await act(c, 'retry', b.editor), 409, 'CONFLICT', 'campaign_on_hold');
    };

    it('paused by an Admin: an Editor cannot start it, an Owner resumes it there', async () => {
      const { start, campaign } = await planned();
      await done(on(campaign, 'pause', admin));
      expect(await get(campaign)).toMatchObject({
        status: 'scheduled',
        // Sent as `pause_all` until the screens know the new kind; the reason says what happened.
        hold: {
          kind: 'pause_all',
          by: { type: 'user', name: admin.name },
          reason:
            'An Owner or Admin stopped its planned start. An Owner or Admin has to resume it.',
        },
        actions: { retry: false, resume: true },
      });
      await heldFor(campaign);
      expect((await task(campaign)).status).toBe('paused');
      await done(on(campaign, 'resume'));
      expect(await get(campaign)).toMatchObject({ status: 'scheduled', hold: null });
      expect(await task(campaign)).toMatchObject({
        status: 'scheduled',
        runAt: start.at.toISOString(),
      });
      // Free again: what an Editor pauses, an Editor resumes.
      await done(on(campaign, 'pause', b.editor));
      expect((await get(campaign)).hold).toBeNull();
      await done(on(campaign, 'resume', b.editor));
      // The run from before the pause is refused; the new one starts it.
      await expect(at(new Date(start.at.getTime() + 60_000))).rejects.toThrow('task_not_current');
      await act(campaign, 'delete-created');
      await h.database.forBusiness(b.id).outboxEvent.updateMany({
        where: { sentAt: null },
        data: { sentAt: new Date() },
      });
    });

    it('run now by an Owner lifts it, within the monthly limit only', async () => {
      const { campaign } = await planned();
      await done(on(campaign, 'pause'));
      await cap(1_000);
      expectError(await on(campaign, 'run-now'), 409, 'CONFLICT', 'monthly_spend_limit_exceeded');
      expectError(await on(campaign, 'resume'), 409, 'CONFLICT', 'monthly_spend_limit_exceeded');
      expect((await get(campaign)).hold).not.toBeNull();
      await cap(1_000_000_000);
      await done(on(campaign, 'run-now'));
      await h.deliverEmails();
      expect(await get(campaign)).toMatchObject({ status: 'active', hold: null });
    });

    it('cancelled by an Owner: only an Owner or Admin plans it again, from the campaign', async () => {
      const { start, campaign } = await planned();
      await done(on(campaign, 'cancel'));
      expect(await get(campaign)).toMatchObject({
        status: 'scheduled',
        hold: { by: { name: b.owner.name } },
        actions: { retry: false, resume: true },
      });
      expectError(await act(campaign, 'retry', b.editor), 409, 'CONFLICT', 'campaign_on_hold');
      expectError(await act(campaign, 'resume', b.editor), 409, 'CONFLICT', 'campaign_on_hold');
      const again = await act(campaign, 'resume', admin);
      expect(again.status, JSON.stringify(again.body)).toBe(202);
      // The run it had before the cancel is refused; the campaign itself is planned again.
      await h.deliverEmails();
      const plannedAgain = await get(campaign);
      expect(plannedAgain).toMatchObject({
        status: 'scheduled',
        hold: null,
        startsAt: start.at.toISOString(),
      });
      expect(plannedAgain.scheduledTaskId).not.toBe(campaign.scheduledTaskId);
    });

    it('a request from before the pause cannot start it, whoever approves it', async () => {
      const { campaign } = await planned();
      const asked = await on(campaign, 'run-now', b.editor);
      expect(asked.status, JSON.stringify(asked.body)).toBe(202);
      const { pendingChange } = asked.body as { pendingChange: { approvalId: string } };
      await done(on(campaign, 'pause'));
      const approval = `/approvals/${pendingChange.approvalId}`;
      expectError(
        await b.call('post', `${approval}/approve`, {}, b.owner),
        409,
        'CONFLICT',
        'campaign_on_hold',
      );
      await b.call('post', `${approval}/cancel`, {}, b.editor);
      await act(campaign, 'delete-created');
      await h.deliverEmails();
      expect(switchedOn()).toEqual([]);
    });

    it('paused by an Editor, then cancelled by the Owner: from then on it is held', async () => {
      const { campaign } = await planned();
      await done(on(campaign, 'pause', b.editor));
      expect((await get(campaign)).hold).toBeNull();
      await done(on(campaign, 'cancel'));
      expect((await get(campaign)).hold).not.toBeNull();
      await act(campaign, 'delete-created');
      await h.deliverEmails();
    });
  });

  it('stopped while it was being made: an Owner’s resume goes on where it stopped', async () => {
    const waiting = await submit(await ready());
    await b.call('post', '/campaigns/pause-all', {}, b.owner);
    await h.deliverEmails();
    expect(await get(waiting)).toMatchObject({
      status: 'blocked',
      problem: { code: 'stopped_by_pause' },
      hold: { kind: 'pause_all' },
    });
    expect(MADE.flatMap(createsOf)).toEqual([]);
    expectError(await act(waiting, 'retry'), 409, 'CONFLICT', 'campaign_on_hold');
    expect((await act(waiting, 'resume')).status).toBe(202);
    // Pressed twice.
    expect((await act(waiting, 'resume')).status).toBe(202);
    await h.deliverEmails();
    expect(await get(waiting)).toMatchObject({ status: 'active', hold: null });
    expect(createsOf('campaign')).toHaveLength(1);
  });

  it('a check fails at the start: not switched on, its task says failed, retry works from both', async () => {
    const { start, campaign } = await planned();
    meta.setRoutes({ ...META, ...noPayment });
    await expect(at(new Date(start.at.getTime() + 60_000))).rejects.toThrow('CONFLICT');
    expect((await get(campaign)).status).toBe('needs_payment_method');
    expect((await task(campaign)).status).toBe('failed');
    expect(switchedOn()).toEqual([]);
    // The queue is done with the failed run.
    await h.database.forBusiness(b.id).outboxEvent.updateMany({
      where: { jobName: 'meta.campaign_start', sentAt: null },
      data: { sentAt: new Date() },
    });
    meta.setRoutes(META);
    const again = await at(new Date(start.at.getTime() + 120_000), async () => {
      const res = await b.call(
        'post',
        `/scheduled-tasks/${campaign.scheduledTaskId ?? ''}/retry`,
        {},
        b.owner,
      );
      await h.deliverEmails();
      return res.status;
    });
    expect(again).toBe(200);
    expect((await get(campaign)).status).toBe('active');
  });
});
