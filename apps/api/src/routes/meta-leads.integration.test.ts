/**
 * Meta instant forms and the lead webhook (Week 3 plan day 16; D18, D19, D23 "Day 16 results"),
 * against recorded Meta responses and a recorded webhook payload, never live calls:
 * - the Page lead subscription: Owner/Admin only, one business per Page (409 page_already_linked),
 *   Meta's refusal recorded as `failed` with a reason, released on unsubscribe;
 * - the lead form builder: questions, privacy link, thank-you screen and consent boxes sent to Meta;
 * - the public webhook: the verify-token handshake; a bad or missing signature is rejected before
 *   anything is stored; the same lead twice makes one contact; an unknown Page is ignored;
 * - processing: contact created (source ad_lead, New), timeline entry, consent only from a ticked
 *   consent box with its exact wording, the team's call reminder without personal data, lead.received
 *   written once per lead, nothing personal in logs or the activity log, in well under 10 seconds;
 * - the 15-minute safety net finds a lead the webhook missed and never duplicates one it handled;
 * - raw lead data is deleted after 30 days.
 */
import { randomInt } from 'node:crypto';
import {
  connectedAssetSchema,
  connectedAssetsSchema,
  consentHistorySchema,
  contactSchema,
  contactTimelineSchema,
  leadFormListSchema,
  leadFormSchema,
  leadListSchema,
  leadSchema,
  metaConnectionSchema,
  notificationListSchema,
  startMetaConnectionResponseSchema,
  type ActivityList,
} from '@marketing-os/contracts';
import { signWebhookForTest } from '@marketing-os/connector-meta';
import {
  fixture,
  TEST_APP_SECRET,
  TEST_PAGE_TOKEN,
  type Recorded,
} from '@marketing-os/connector-meta/testing';
import { createLogger, getContext } from '@marketing-os/core';
import { asSystemIn, createLeadReplies, leadAlertConsumer } from '@marketing-os/gateway';
import { fakeLeadReplySender } from '@marketing-os/gateway/testing';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createHarness,
  expectError,
  TEST_WEBHOOK_VERIFY_TOKEN,
  type TestUser,
} from '../test/accounts-harness.js';

// Connects far more often than the per-user limits allow; the limits are tested elsewhere.
// Week 7: every lead here also goes through the instant reply and the team's reminder, with providers that send nothing.
const whatsapp = fakeLeadReplySender('whatsapp');
const email = fakeLeadReplySender('email');
const h = createHarness({
  meta: true,
  capture: true,
  eventConsumers: ({ platform }) => [
    createLeadReplies({ platform, senders: [whatsapp, email], now: () => h.clock.now }).consumer,
    leadAlertConsumer,
  ],
  rateLimits: { hit: () => Promise.resolve({ count: 1, resetMs: 60_000 }) },
});
const meta = (() => {
  if (h.meta === undefined) throw new Error('meta harness missing');
  return h.meta;
})();

afterAll(() => h.close());

/** The person in fixtures/lead.json: none of it may reach a log or the activity log. */
const PERSON = ['Asha Rao', '98400 77777', '9840077777', 'asha.rao@example.com', 'Chennai'];
const ANSWER = 'Teeth whitening';
const LEAD_ID = '5001001001';
const FORM_ID = '4001001001';

const WHATSAPP_WORDING = 'Yes, Sunrise Dental may send me WhatsApp messages about my enquiry.';
const EMAIL_WORDING = 'Yes, Sunrise Dental may email me offers and reminders.';

/** A Facebook Page ID of this run: Pages are claimed across businesses, so never reuse one. */
const newPageId = () => `27${String(randomInt(10_000_000_000, 99_999_999_999))}`;

interface Business {
  id: string;
  owner: TestUser;
  admin: TestUser;
  editor: TestUser;
  viewer: TestUser;
  pageId: string;
  routes(overrides?: Record<string, Recorded | Recorded[]>): Record<string, Recorded | Recorded[]>;
  get(path: string, as?: TestUser): request.Test;
  post(path: string, body: unknown, as?: TestUser): request.Test;
  del(path: string, as?: TestUser): request.Test;
}

let count = 0;

function pageRoutes(pageId: string): Record<string, Recorded> {
  const debug = structuredClone(fixture('debug-token'));
  const body = debug.body as {
    data: { granular_scopes: { scope: string; target_ids: string[] }[] };
  };
  for (const scope of body.data.granular_scopes) {
    if (scope.scope === 'pages_show_list') scope.target_ids = [pageId];
  }
  const page = fixture('page').body as Record<string, unknown>;
  return {
    debug_token: debug,
    'act_1001001001/promote_pages': { status: 200, body: { data: [{ id: pageId }], paging: {} } },
    [pageId]: { status: 200, body: { ...page, id: pageId } },
    [`${pageId}?fields=access_token`]: {
      status: 200,
      body: { id: pageId, access_token: TEST_PAGE_TOKEN },
    },
    [`POST ${pageId}/subscribed_apps`]: fixture('subscribed-apps-success'),
    [`DELETE ${pageId}/subscribed_apps`]: fixture('subscribed-apps-success'),
    [`POST ${pageId}/leadgen_forms`]: fixture('leadgen-form-created'),
    [`${pageId}/leadgen_forms`]: fixture('leadgen-forms'),
    [LEAD_ID]: fixture('lead'),
    [`${FORM_ID}/leads`]: fixture('form-leads'),
  };
}

/** A business with an Owner, Admin, Editor and Viewer, connected to Facebook with `pageId`. */
async function connectedBusiness(pageId = newPageId()): Promise<Business> {
  count += 1;
  const owner = h.user(`lead-owner-${String(count)}`);
  const admin = h.user(`lead-admin-${String(count)}`);
  const editor = h.user(`lead-editor-${String(count)}`);
  const viewer = h.user(`lead-viewer-${String(count)}`);
  const id = (await h.createBusiness(owner, `Lead Co ${String(count)}`)).id;
  await h.addMember(id, owner, admin, 'admin');
  await h.addMember(id, owner, editor, 'editor');
  await h.addMember(id, owner, viewer, 'viewer');
  const metaUserId = `8${String(randomInt(100_000_000_000, 999_999_999_999))}`;
  const auth = (req: request.Test, as: TestUser) => req.set('Authorization', `Bearer ${as.token}`);
  const business: Business = {
    id,
    owner,
    admin,
    editor,
    viewer,
    pageId,
    routes: (overrides = {}) => ({
      'oauth/access_token': fixture('oauth-exchange'),
      'me/permissions': fixture('permissions-all'),
      me: { status: 200, body: { id: metaUserId, client_business_id: '9876543210' } },
      '9876543210': fixture('business'),
      act_1001001001: fixture('ad-account-active'),
      act_1001001002: fixture('ad-account-disabled'),
      'act_1001001001/adspixels': fixture('adspixels-empty'),
      'act_1001001002/adspixels': fixture('adspixels-empty'),
      'act_1001001002/promote_pages': fixture('error-permission'),
      '3001001001': fixture('ig-user'),
      ...pageRoutes(pageId),
      ...overrides,
    }),
    get: (path, as = owner) => auth(request(h.app).get(`/api/v1/businesses/${id}${path}`), as),
    post: (path, body, as = owner) =>
      auth(request(h.app).post(`/api/v1/businesses/${id}${path}`), as).send(body as object),
    del: (path, as = owner) => auth(request(h.app).delete(`/api/v1/businesses/${id}${path}`), as),
  };
  meta.setRoutes(business.routes());
  const started = await business.post('/connections/meta/start', {});
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  const state =
    new URL(startMetaConnectionResponseSchema.parse(started.body).url).searchParams.get('state') ??
    '';
  const completed = await business.post('/connections/meta/complete', {
    code: 'AQBrecordedCode',
    state,
  });
  expect(completed.status, JSON.stringify(completed.body)).toBe(200);
  expect(metaConnectionSchema.parse(completed.body).status).toBe('active');
  await h.deliverEmails();
  return business;
}

/** The Page's asset ID in the business, after the Owner selected it. */
async function selectPage(b: Business): Promise<string> {
  const assets = connectedAssetsSchema.parse((await b.get('/connections/meta/assets')).body);
  const page = assets.assets.find((a) => a.kind === 'page' && a.externalId === b.pageId);
  if (page === undefined) throw new Error('page missing');
  const res = await request(h.app)
    .put(`/api/v1/businesses/${b.id}/connections/meta/assets/selection`)
    .set('Authorization', `Bearer ${b.owner.token}`)
    .send({ assetIds: [page.id] });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return page.id;
}

async function subscribe(b: Business, assetId: string, as: TestUser = b.admin) {
  return b.post(`/connections/meta/pages/${assetId}/lead-webhook`, {}, as);
}

/** A business whose Page sends its leads here, with our form (consent boxes) on it. */
async function readyBusiness(): Promise<Business & { assetId: string; formId: string }> {
  const b = await connectedBusiness();
  const assetId = await selectPage(b);
  meta.setRoutes(b.routes());
  const sub = await subscribe(b, assetId);
  expect(sub.status, JSON.stringify(sub.body)).toBe(200);
  const field = await b.post('/contacts/fields', { label: 'Treatment', type: 'text' });
  expect(field.status, JSON.stringify(field.body)).toBe(201);
  const created = await b.post(
    '/lead-forms',
    {
      pageId: assetId,
      name: 'Free dental check-up',
      locale: 'en_GB',
      questions: [
        { type: 'full_name' },
        { type: 'phone' },
        { type: 'email' },
        { type: 'city' },
        {
          type: 'custom',
          label: 'Which treatment?',
          customFieldId: (field.body as { id: string }).id,
        },
      ],
      consent: {
        whatsapp: { text: WHATSAPP_WORDING },
        email: { text: EMAIL_WORDING },
      },
      privacyPolicy: { url: 'https://sunrise.example.com/privacy' },
      thankYou: { title: 'Thank you! We will call you soon.' },
    },
    b.editor,
  );
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return { ...b, assetId, formId: leadFormSchema.parse(created.body).id };
}

function webhookBody(pageId: string, leadId = LEAD_ID): string {
  const body = structuredClone(fixture('webhook-leadgen').body) as {
    entry: { id: string; changes: { value: { page_id: string; leadgen_id: string } }[] }[];
  };
  for (const entry of body.entry) {
    entry.id = pageId;
    for (const change of entry.changes) {
      change.value.page_id = pageId;
      change.value.leadgen_id = leadId;
    }
  }
  return JSON.stringify(body);
}

function postWebhook(
  raw: string,
  signature: string | null = signWebhookForTest(raw, TEST_APP_SECRET),
) {
  const req = request(h.app).post('/api/v1/webhooks/meta').set('Content-Type', 'application/json');
  return (signature === null ? req : req.set('X-Hub-Signature-256', signature)).send(raw);
}

/** Runs the outbox until nothing new is queued (the lead job queues lead.received). */
async function drain() {
  await h.deliverEmails();
  await h.deliverEmails();
}

function system<T>(b: { id: string }, fn: () => Promise<T>): Promise<T> {
  return asSystemIn(h.database, b.id, 'test-meta-leads', fn);
}

async function activity(b: Business, action: string) {
  const res = await b.get(`/activity?action=${action}&limit=100`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as ActivityList).data;
}

async function outboxOf(b: Business, jobName: string) {
  return system(b, () => getContext().db.outboxEvent.findMany({ where: { jobName } }));
}

describe('the webhook handshake (GET)', () => {
  it('echoes the challenge for the right verify token', async () => {
    const res = await request(h.app).get('/api/v1/webhooks/meta').query({
      'hub.mode': 'subscribe',
      'hub.verify_token': TEST_WEBHOOK_VERIFY_TOKEN,
      'hub.challenge': '1158201444',
    });
    expect(res.status).toBe(200);
    expect(res.text).toBe('1158201444');
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
  });

  it('refuses a wrong token and a strange challenge', async () => {
    const wrong = await request(h.app).get('/api/v1/webhooks/meta').query({
      'hub.mode': 'subscribe',
      'hub.verify_token': 'not-the-token-0123456789',
      'hub.challenge': '1158201444',
    });
    expectError(wrong, 403, 'FORBIDDEN');
    const odd = await request(h.app).get('/api/v1/webhooks/meta').query({
      'hub.mode': 'subscribe',
      'hub.verify_token': TEST_WEBHOOK_VERIFY_TOKEN,
      'hub.challenge': '<script>',
    });
    expectError(odd, 400, 'VALIDATION_ERROR');
  });
});

describe('the webhook and the general per-IP limit (day 17)', () => {
  it('a burst of validly signed calls is never 429; unsigned, wrongly signed and GET calls are', async () => {
    const small = createHarness({
      meta: true,
      generalRateLimits: { perIpPerMinute: 5, perUserPerMinute: 1000 },
    });
    try {
      const raw = webhookBody(newPageId());
      const call = (signature?: string) => {
        const req = request(small.app)
          .post('/api/v1/webhooks/meta')
          .set('Content-Type', 'application/json');
        return (signature === undefined ? req : req.set('X-Hub-Signature-256', signature)).send(
          raw,
        );
      };
      const valid = signWebhookForTest(raw, TEST_APP_SECRET);
      const wrong = signWebhookForTest(raw, 'not-the-app-secret');
      const burst = await Promise.all(Array.from({ length: 40 }, () => call(valid)));
      expect(burst.map((res) => res.status)).toEqual(Array.from({ length: 40 }, () => 200));
      // The burst used none of the limit: five bad calls are answered, then they are refused.
      const bad: number[] = [];
      for (const signature of [undefined, wrong, undefined, wrong, undefined, wrong, undefined]) {
        bad.push((await call(signature)).status);
      }
      expect(bad).toEqual([401, 401, 401, 401, 401, 429, 429]);
      const handshake = await request(small.app).get('/api/v1/webhooks/meta').query({
        'hub.mode': 'subscribe',
        'hub.verify_token': TEST_WEBHOOK_VERIFY_TOKEN,
        'hub.challenge': '1',
      });
      expectError(handshake, 429, 'RATE_LIMITED');
      // Someone else's bad calls from the same address never stop Meta's.
      expect((await call(valid)).status).toBe(200);
    } finally {
      await small.close();
    }
  });
});

describe('Page lead subscription', () => {
  it('subscribes a selected Page (Owner or Admin); Editors and Viewers cannot', async () => {
    const b = await connectedBusiness();
    const assetId = await selectPage(b);
    meta.setRoutes(b.routes());
    expectError(await subscribe(b, assetId, b.editor), 403, 'FORBIDDEN');
    expectError(await subscribe(b, assetId, b.viewer), 403, 'FORBIDDEN');
    expectError(
      await b.post(`/connections/meta/pages/${assetId}/lead-webhook`, { extra: true }, b.admin),
      400,
      'VALIDATION_ERROR',
    );
    const res = await subscribe(b, assetId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const page = connectedAssetSchema.parse(res.body);
    expect(page).toMatchObject({ kind: 'page', leadWebhookStatus: 'subscribed' });
    // Meta was asked with the Page token, for the leadgen field.
    const call = meta.requests().find((r) => r.method === 'POST');
    expect(call?.url.pathname).toMatch(new RegExp(`/${b.pageId}/subscribed_apps$`));
    expect(call?.form?.get('subscribed_fields')).toBe('leadgen');
    expect(call?.url.searchParams.get('access_token')).toBe(TEST_PAGE_TOKEN);
    // The 15-minute safety net is a hidden system task (rule 8), repeating.
    const tasks = await system(b, () =>
      getContext().db.scheduledTask.findMany({ where: { kind: 'meta.leads_safety_net' } }),
    );
    expect(tasks).toEqual([
      expect.objectContaining({ status: 'scheduled', hidden: true, repeatPattern: '*/15 * * * *' }),
    ]);
    expect(await activity(b, 'meta.lead_webhook_changed')).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({ status: 'subscribed', cause: 'subscribe' }) as unknown,
      }),
    ]);
  });

  it('a Page not selected is 409 page_not_selected; another business asset is 404', async () => {
    const b = await connectedBusiness();
    const other = await connectedBusiness();
    const otherAsset = await selectPage(other);
    const assets = connectedAssetsSchema.parse((await b.get('/connections/meta/assets')).body);
    const page = assets.assets.find((a) => a.kind === 'page');
    meta.setRoutes(b.routes());
    expectError(await subscribe(b, page?.id ?? ''), 409, 'CONFLICT', 'page_not_selected');
    expectError(await subscribe(b, otherAsset), 404, 'NOT_FOUND');
    // Something that is not an ID at all is not found either.
    expectError(await subscribe(b, 'not-an-id'), 404, 'NOT_FOUND');
    expectError(await b.get('/lead-forms/not-an-id'), 404, 'NOT_FOUND');
    expectError(await b.get('/leads/not-an-id'), 404, 'NOT_FOUND');
  });

  it('a Page that already sends its leads to another business is 409 page_already_linked', async () => {
    const first = await connectedBusiness();
    const firstAsset = await selectPage(first);
    meta.setRoutes(first.routes());
    expect((await subscribe(first, firstAsset)).status).toBe(200);

    const second = await connectedBusiness(first.pageId);
    const secondAsset = await selectPage(second);
    meta.setRoutes(second.routes());
    const res = await subscribe(second, secondAsset);
    expectError(res, 409, 'CONFLICT', 'page_already_linked');
    expect(JSON.stringify(res.body)).not.toContain('Lead Co');
    // Meta was not asked, and the second business's Page is unchanged.
    expect(meta.requests().filter((r) => r.method === 'POST')).toEqual([]);
    const assets = connectedAssetsSchema.parse((await second.get('/connections/meta/assets')).body);
    expect(assets.assets.find((a) => a.id === secondAsset)).toMatchObject({
      leadWebhookStatus: 'not_subscribed',
    });

    // Once the first business turns it off, the second may have it.
    meta.setRoutes(first.routes());
    const off = await first.del(`/connections/meta/pages/${firstAsset}/lead-webhook`, first.admin);
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(connectedAssetSchema.parse(off.body)).toMatchObject({
      leadWebhookStatus: 'not_subscribed',
    });
    expect(meta.requests().map((r) => r.method)).toContain('DELETE');
    meta.setRoutes(second.routes());
    expect((await subscribe(second, secondAsset)).status).toBe(200);
  });

  it("Meta's refusal leaves the Page failed with a reason (and frees it)", async () => {
    const b = await connectedBusiness();
    const assetId = await selectPage(b);
    meta.setRoutes(b.routes({ [`POST ${b.pageId}/subscribed_apps`]: fixture('error-permission') }));
    const res = await subscribe(b, assetId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(connectedAssetSchema.parse(res.body)).toMatchObject({
      leadWebhookStatus: 'failed',
      leadWebhookFailure: 'permission_missing',
    });
    const route = await meta.webhookStore.resolveLeadPage(b.pageId);
    expect(route).toEqual({ kind: 'unknown' });
  });
});

describe('lead form builder', () => {
  it('creates the form on the Page with the questions, privacy link, thank-you screen and consent boxes', async () => {
    const b = await readyBusiness();
    const post = meta
      .requests()
      .find((r) => r.method === 'POST' && r.url.pathname.endsWith('/leadgen_forms'));
    const form = post?.form;
    expect(post?.url.pathname).toMatch(new RegExp(`/${b.pageId}/leadgen_forms$`));
    expect(JSON.parse(form?.get('questions') ?? '[]')).toEqual([
      { type: 'FULL_NAME', key: 'full_name' },
      { type: 'PHONE', key: 'phone' },
      { type: 'EMAIL', key: 'email' },
      { type: 'CITY', key: 'city' },
      { type: 'CUSTOM', key: 'question_1', label: 'Which treatment?' },
    ]);
    expect(JSON.parse(form?.get('privacy_policy') ?? '{}')).toEqual({
      url: 'https://sunrise.example.com/privacy',
      link_text: 'Privacy policy',
    });
    expect(JSON.parse(form?.get('thank_you_page') ?? '{}')).toMatchObject({
      title: 'Thank you! We will call you soon.',
      button_type: 'NONE',
    });
    const disclaimer = JSON.parse(form?.get('custom_disclaimer') ?? '{}') as {
      checkboxes: {
        key: string;
        text: string;
        is_required: boolean;
        is_checked_by_default: boolean;
      }[];
    };
    expect(disclaimer.checkboxes).toEqual([
      {
        key: 'consent_whatsapp',
        text: WHATSAPP_WORDING,
        is_required: false,
        is_checked_by_default: false,
      },
      {
        key: 'consent_email',
        text: EMAIL_WORDING,
        is_required: false,
        is_checked_by_default: false,
      },
    ]);
    expect(form?.get('locale')).toBe('EN_GB');

    const view = leadFormSchema.parse((await b.get(`/lead-forms/${b.formId}`, b.viewer)).body);
    expect(view).toMatchObject({
      metaFormId: FORM_ID,
      origin: 'marketing_os',
      page: { assetId: b.assetId, externalId: b.pageId },
      consent: { whatsapp: { text: WHATSAPP_WORDING }, email: { text: EMAIL_WORDING } },
      createdBy: { type: 'user', name: b.editor.name },
    });
    const list = leadFormListSchema.parse((await b.get('/lead-forms', b.viewer)).body);
    expect(list.data.map((f) => f.id)).toEqual([b.formId]);
  });

  it('checks the input and the role', async () => {
    const b = await readyBusiness();
    const base = {
      pageId: b.assetId,
      name: 'Another form',
      questions: [{ type: 'phone' }],
      privacyPolicy: { url: 'https://sunrise.example.com/privacy' },
      thankYou: { title: 'Thanks' },
    };
    const { privacyPolicy: _p, ...noPrivacy } = base;
    const missing = await b.post('/lead-forms', noPrivacy);
    expectError(missing, 400, 'VALIDATION_ERROR');
    expect((missing.body as { error: { details: unknown } }).error.details).toMatchObject({
      issues: [{ path: 'privacyPolicy', code: 'privacy_policy_required' }],
    });
    expectError(
      await b.post('/lead-forms', { ...base, questions: [{ type: 'city' }] }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(await b.post('/lead-forms', base, b.viewer), 403, 'FORBIDDEN');
    const other = await connectedBusiness();
    const otherAsset = await selectPage(other);
    const res = await b.post('/lead-forms', { ...base, pageId: otherAsset });
    expectError(res, 400, 'VALIDATION_ERROR');
  });

  it('uses the privacy policy page accepted in the Brain when the request has none', async () => {
    const b = await readyBusiness();
    const patch = (fields: object, as: TestUser = b.editor) =>
      request(h.app)
        .patch(`/api/v1/businesses/${b.id}/brain`)
        .set('Authorization', `Bearer ${as.token}`)
        .send({ fields });
    // Like other fields: Viewers cannot set it; https only.
    const link = 'https://sunrise.example.com/legal/privacy-policy';
    expectError(await patch({ 'links.privacyPolicy': link }, b.viewer), 403, 'FORBIDDEN');
    expectError(
      await patch({ 'links.privacyPolicy': 'http://sunrise.example.com/privacy' }),
      400,
      'VALIDATION_ERROR',
    );
    const saved = await patch({ 'links.privacyPolicy': link });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    const form = {
      pageId: b.assetId,
      name: 'Form with the Brain link',
      questions: [{ type: 'phone' }],
      thankYou: { title: 'Thanks' },
    };
    meta.setRoutes(
      b.routes({ [`POST ${b.pageId}/leadgen_forms`]: { status: 200, body: { id: '4001001077' } } }),
    );
    const created = await b.post('/lead-forms', form, b.editor);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(leadFormSchema.parse(created.body).privacyPolicy).toEqual({
      url: link,
      linkText: 'Privacy policy',
    });
    const sent = meta.requests().find((r) => r.url.pathname.endsWith('/leadgen_forms'));
    expect(sent?.form?.get('privacy_policy')).toContain(link);
    // The request's own link still wins.
    meta.setRoutes(
      b.routes({ [`POST ${b.pageId}/leadgen_forms`]: { status: 200, body: { id: '4001001078' } } }),
    );
    const own = await b.post('/lead-forms', {
      ...form,
      privacyPolicy: { url: 'https://other.example.com/privacy' },
    });
    expect(leadFormSchema.parse(own.body).privacyPolicy?.url).toBe(
      'https://other.example.com/privacy',
    );
  });

  it('refresh reads the forms already on the Page (those never record consent)', async () => {
    const b = await readyBusiness();
    meta.setRoutes(b.routes());
    const res = await b.post('/lead-forms/refresh', { pageId: b.assetId }, b.editor);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const forms = leadFormListSchema.parse(res.body).data;
    expect(forms.map((f) => [f.metaFormId, f.origin])).toEqual([
      [`4001001002`, 'meta'],
      [FORM_ID, 'marketing_os'],
    ]);
    const found = forms.find((f) => f.metaFormId === '4001001002');
    expect(found).toMatchObject({ consent: null, locale: 'en_GB' });
    expect(found?.questions.map((q) => [q.type, q.contactField])).toEqual([
      ['full_name', 'name'],
      ['email', 'email'],
      ['phone', 'phone'],
      ['custom', 'timeline'],
    ]);
  });
});

describe('the webhook (POST) and lead processing', () => {
  it('rejects a bad or missing signature before storing anything', async () => {
    const b = await readyBusiness();
    const raw = webhookBody(b.pageId);
    expectError(await postWebhook(raw, null), 401, 'UNAUTHENTICATED');
    expectError(await postWebhook(raw, 'sha256=' + '0'.repeat(64)), 401, 'UNAUTHENTICATED');
    expectError(
      await postWebhook(raw, signWebhookForTest(raw, 'another-app-secret-0123456789abc')),
      401,
      'UNAUTHENTICATED',
    );
    // Signed for another body.
    expectError(
      await postWebhook(
        raw,
        signWebhookForTest(raw.replace(LEAD_ID, '5001001009'), TEST_APP_SECRET),
      ),
      401,
      'UNAUTHENTICATED',
    );
    const events = await system(b, () => getContext().db.webhookEvent.count());
    expect(events).toBe(0);
    expect(await outboxOf(b, 'meta.lead_process')).toEqual([]);
  });

  it('turns a recorded lead into a contact in well under 10 seconds, once', async () => {
    const b = await readyBusiness();
    meta.setRoutes(b.routes());
    const raw = webhookBody(b.pageId);
    const started = Date.now();
    const res = await postWebhook(raw);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({});
    await drain();
    const leads = leadListSchema.parse((await b.get('/leads', b.viewer)).body).data;
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(leads).toHaveLength(1);
    const lead = leads[0];
    if (lead?.contact === null || lead === undefined) throw new Error('contact missing');
    expect(lead).toMatchObject({
      metaLeadId: LEAD_ID,
      via: 'webhook',
      contactOutcome: 'created',
      form: { id: b.formId, metaFormId: FORM_ID, name: 'Free dental check-up' },
      pageExternalId: b.pageId,
      source: {
        metaCampaignId: '6003003003',
        metaAdsetId: '6002002002',
        metaAdId: '6001001001',
        isOrganic: false,
      },
      consentGiven: { whatsapp: true, email: false },
      contact: { name: 'Asha Rao', phone: '+919840077777', email: 'asha.rao@example.com' },
    });
    expect(lead.answers).toEqual(
      expect.arrayContaining([
        { question: 'full_name', answer: 'Asha Rao' },
        { question: 'Which treatment?', answer: ANSWER },
      ]),
    );
    const contactId = lead.contact.id;

    // The contact: source ad_lead, lead status New, the custom answer in its field.
    const contact = await b.get(`/contacts/${contactId}`);
    expect(contact.body).toMatchObject({
      source: 'ad_lead',
      leadStatus: 'new',
      city: 'Chennai',
    });
    expect(JSON.stringify((contact.body as { customFields: unknown }).customFields)).toContain(
      ANSWER,
    );
    // Timeline: the lead, with the form and the answers.
    const timeline = contactTimelineSchema.parse(
      (await b.get(`/contacts/${contactId}/timeline`)).body,
    ).data;
    expect(timeline.map((e) => e.type)).toContain('ad_lead.received');
    expect(timeline.find((e) => e.type === 'ad_lead.received')?.data).toMatchObject({
      formId: b.formId,
      formName: 'Free dental check-up',
      via: 'webhook',
      consentGiven: { whatsapp: true, email: false },
    });
    // Week 5: the touch, in the timeline as on the contact.
    const { firstTouch, lastTouch } = contactSchema.parse(contact.body);
    expect(firstTouch).toMatchObject({ source: 'meta_lead_ad', utm: {} });
    expect(lastTouch).toEqual(firstTouch);
    expect(timeline.find((e) => e.type === 'ad_lead.received')?.data.touch).toEqual(firstTouch);
    // Consent: WhatsApp only (ticked), with the exact wording; the email alone is not consent.
    const consents = consentHistorySchema.parse(
      (await b.get(`/contacts/${contactId}/consents`)).body,
    ).data;
    expect(consents).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        status: 'granted',
        source: 'ad_lead',
        wording: WHATSAPP_WORDING,
      }),
    ]);

    // The team's call reminder: Owners and Admins, link to the contact, no personal data.
    for (const member of [b.owner, b.admin]) {
      const list = notificationListSchema
        .parse((await b.get('/notifications?limit=100', member)).body)
        .data.filter((n) => n.type === 'lead.new');
      expect(list).toHaveLength(1);
      expect(list[0]?.link).toBe(`/b/${b.id}/contacts/${contactId}`);
      const text = JSON.stringify(list);
      for (const personal of PERSON) expect(text).not.toContain(personal);
    }
    const editorNotes = notificationListSchema
      .parse((await b.get('/notifications?limit=100', b.editor)).body)
      .data.filter((n) => n.type === 'lead.new');
    expect(editorNotes).toEqual([]);

    // lead.received: once, IDs and flags only.
    const events = await outboxOf(b, 'lead.received');
    expect(events).toHaveLength(1);
    const payload = events[0]?.payload as { event: Record<string, unknown> };
    expect(payload.event).toMatchObject({
      type: 'lead.received',
      version: 1,
      source: 'meta_lead_ad',
      businessId: b.id,
      entityId: lead.id,
      data: {
        leadId: lead.id,
        contactId,
        contactOutcome: 'created',
        hasPhone: true,
        hasEmail: true,
        consentGiven: { whatsapp: true, email: false },
      },
    });
    for (const personal of [...PERSON, ANSWER]) {
      expect(JSON.stringify(payload)).not.toContain(personal);
    }

    // The same lead again (Meta retries): one contact, one lead, no new job or event.
    expect((await postWebhook(raw)).status).toBe(200);
    await drain();
    expect(leadListSchema.parse((await b.get('/leads')).body).data).toHaveLength(1);
    expect(await outboxOf(b, 'meta.lead_process')).toHaveLength(1);
    expect(await outboxOf(b, 'lead.received')).toHaveLength(1);
    const contacts = await system(b, () => getContext().db.contact.count());
    expect(contacts).toBe(1);

    // Activity log: IDs only.
    const log = await activity(b, 'meta.lead_received');
    expect(log).toHaveLength(1);
    const logText = JSON.stringify(
      await b.get('/activity?limit=100').then((r) => r.body as unknown),
    );
    for (const personal of [...PERSON, ANSWER]) expect(logText).not.toContain(personal);
  });

  it('ignores a lead for a Page no business receives, and logs only IDs', async () => {
    const pageId = newPageId();
    const raw = webhookBody(pageId, '5009009009');
    const res = await postWebhook(raw);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const line = h.logs.find((l) => l.includes('5009009009'));
    expect(line).toBeDefined();
    expect(line).toContain(pageId);
  });

  it('a lead on a form made outside Marketing OS records no consent, even when ticked', async () => {
    const b = await readyBusiness();
    meta.setRoutes(b.routes());
    expect((await b.post('/lead-forms/refresh', { pageId: b.assetId })).status).toBe(200);
    const lead = structuredClone(fixture('lead'));
    (lead.body as Record<string, unknown>)['id'] = '5001001003';
    (lead.body as Record<string, unknown>)['form_id'] = '4001001002';
    (lead.body as { custom_disclaimer_responses: unknown[] }).custom_disclaimer_responses = [
      { checkbox_key: 'consent_whatsapp', is_checked: '1' },
      { checkbox_key: 'consent_email', is_checked: '1' },
    ];
    meta.setRoutes(b.routes({ '5001001003': lead }));
    expect((await postWebhook(webhookBody(b.pageId, '5001001003'))).status).toBe(200);
    await drain();
    const [stored] = leadListSchema.parse((await b.get('/leads')).body).data;
    expect(stored).toMatchObject({
      metaLeadId: '5001001003',
      consentGiven: { whatsapp: false, email: false },
    });
    const consents = consentHistorySchema.parse(
      (await b.get(`/contacts/${stored?.contact?.id ?? ''}/consents`)).body,
    ).data;
    expect(consents).toEqual([]);
  });

  it('a lead on our form with no box ticked records no consent (a phone is not WhatsApp consent)', async () => {
    const b = await readyBusiness();
    const lead = structuredClone(fixture('lead'));
    (lead.body as { custom_disclaimer_responses: unknown[] }).custom_disclaimer_responses = [];
    meta.setRoutes(b.routes({ [LEAD_ID]: lead }));
    expect((await postWebhook(webhookBody(b.pageId))).status).toBe(200);
    await drain();
    const [stored] = leadListSchema.parse((await b.get('/leads')).body).data;
    expect(stored?.consentGiven).toEqual({ whatsapp: false, email: false });
    const consents = consentHistorySchema.parse(
      (await b.get(`/contacts/${stored?.contact?.id ?? ''}/consents`)).body,
    ).data;
    expect(consents).toEqual([]);
  });

  it('after unsubscribing, the Page leads are ignored', async () => {
    const b = await readyBusiness();
    meta.setRoutes(b.routes());
    expect((await b.del(`/connections/meta/pages/${b.assetId}/lead-webhook`)).status).toBe(200);
    expect((await postWebhook(webhookBody(b.pageId))).status).toBe(200);
    await drain();
    expect(leadListSchema.parse((await b.get('/leads')).body).data).toEqual([]);
  });
});

describe('the safety net and the clean-up', () => {
  it('finds a lead the webhook missed and never duplicates one it handled; raw data goes after 30 days', async () => {
    const b = await readyBusiness();
    meta.setRoutes(b.routes());
    // The webhook brings lead 5001001001.
    expect((await postWebhook(webhookBody(b.pageId))).status).toBe(200);
    await drain();
    // Meta's list of the form's leads holds it again plus 5001001002, which never came by webhook.
    const both = structuredClone(fixture('form-leads'));
    const handled = fixture('lead').body as Record<string, unknown>;
    (both.body as { data: unknown[] }).data.unshift(handled);
    meta.setRoutes(b.routes({ [`${FORM_ID}/leads`]: both }));
    const start = h.clock.now;
    h.clock.now = new Date(start.getTime() + 16 * 60_000);
    try {
      await drain();
      const leads = leadListSchema.parse((await b.get('/leads')).body).data;
      expect(leads.map((l) => [l.metaLeadId, l.via]).sort()).toEqual([
        ['5001001001', 'webhook'],
        ['5001001002', 'safety_net'],
      ]);
      // The new lead has a phone but no consent box: no consent; one lead.received each.
      expect(await outboxOf(b, 'lead.received')).toHaveLength(2);
      // The read used the form's leads edge with a time filter (recent leads only).
      const read = meta.urls().find((u) => u.pathname.endsWith(`/${FORM_ID}/leads`));
      expect(read?.searchParams.get('filtering')).toContain('time_created');
      // The task repeats in place: one row, scheduled again 15 minutes on.
      const tasks = await system(b, () =>
        getContext().db.scheduledTask.findMany({ where: { kind: 'meta.leads_safety_net' } }),
      );
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.status).toBe('scheduled');
      expect(tasks[0]?.runAt.getTime()).toBeGreaterThan(h.clock.now.getTime());

      // 30 days on: the raw payloads and webhook events are deleted; the leads stay.
      h.clock.now = new Date(start.getTime() + 30 * 24 * 60 * 60_000 + 60 * 60_000);
      meta.setRoutes(b.routes({ [`${FORM_ID}/leads`]: { status: 200, body: { data: [] } } }));
      await drain();
      const counts = await system(b, async () => ({
        payloads: await getContext().db.metaLeadPayload.count(),
        events: await getContext().db.webhookEvent.count(),
        leads: await getContext().db.metaLead.count(),
      }));
      expect(counts).toEqual({ payloads: 0, events: 0, leads: 2 });
      const lead = leadSchema.parse((await b.get(`/leads/${leads[0]?.id ?? ''}`)).body);
      expect(lead).toMatchObject({ answers: null, answersKeptUntil: null });
    } finally {
      h.clock.now = start;
    }
    // Three rounds of every business's outbox, the last one 30 days on: over 10 s on a busy laptop.
  }, 45_000);
});

describe('when things go wrong (Week 10)', () => {
  const leadsOf = async (b: Business) => leadListSchema.parse((await b.get('/leads')).body).data;
  const contactsOf = (b: Business) => system(b, () => getContext().db.contact.count());
  const healthTask = (b: Business) =>
    system(b, () =>
      getContext().db.scheduledTask.findFirstOrThrow({
        where: { kind: 'meta.token_health', status: 'scheduled' },
      }),
    );
  /** The next 15-minute safety net. */
  async function nextRound(b: Business, routes: Record<string, Recorded | Recorded[]> = {}) {
    meta.setRoutes(b.routes(routes));
    h.clock.now = new Date(h.clock.now.getTime() + 16 * 60_000);
    await drain();
  }

  it('Meta sends the same event 30 times, at once and again later: one lead, one contact', async () => {
    const b = await readyBusiness();
    meta.setRoutes(b.routes());
    const raw = webhookBody(b.pageId);
    const burst = await Promise.all(Array.from({ length: 20 }, () => postWebhook(raw)));
    expect(new Set(burst.map((r) => r.status))).toEqual(new Set([200]));
    await drain();
    for (let i = 0; i < 10; i += 1) expect((await postWebhook(raw)).status).toBe(200);
    await drain();
    expect(await leadsOf(b)).toHaveLength(1);
    expect(await contactsOf(b)).toBe(1);
    expect(await outboxOf(b, 'meta.lead_process')).toHaveLength(1);
    expect(await outboxOf(b, 'lead.received')).toHaveLength(1);
  }, 45_000);

  it('events out of order: the older lead arriving last is stored with its own time, and nothing is doubled', async () => {
    const b = await readyBusiness();
    const newer = structuredClone(fixture('lead'));
    Object.assign(newer.body as object, {
      id: '5001001007',
      created_time: '2026-12-21T09:00:00+0000',
    });
    meta.setRoutes(b.routes({ '5001001007': newer }));
    // The newer enquiry of the same person first, then the older one, then the newer once more.
    for (const id of ['5001001007', LEAD_ID, '5001001007']) {
      expect((await postWebhook(webhookBody(b.pageId, id))).status).toBe(200);
      await drain();
    }
    const leads = await leadsOf(b);
    expect(leads.map((l) => l.metaLeadId).sort()).toEqual([LEAD_ID, '5001001007']);
    expect(new Set(leads.map((l) => l.submittedAt)).size).toBe(2);
    // One person: one contact, whose last touch is still the newer enquiry.
    expect(await contactsOf(b)).toBe(1);
    const contact = await system(b, () =>
      getContext().db.contact.findFirstOrThrow({ include: { lastTouch: true, firstTouch: true } }),
    );
    const at = (id: string) => leads.find((l) => l.metaLeadId === id)?.submittedAt;
    const times = [at(LEAD_ID), at('5001001007')].sort();
    expect(contact.firstTouch?.occurredAt.toISOString()).toBe(times[0]);
    expect(contact.lastTouch?.occurredAt.toISOString()).toBe(times[1]);
  }, 45_000);

  it('Meta is down for a while: the lead waits, and arrives by itself', async () => {
    const b = await readyBusiness();
    const start = h.clock.now;
    try {
      meta.setRoutes(b.routes({ [LEAD_ID]: fixture('error-server') }));
      expect((await postWebhook(webhookBody(b.pageId))).status).toBe(200);
      await expect(drain()).rejects.toThrow('SERVICE_UNAVAILABLE');
      // That was its last attempt: the job is not run again.
      await system(b, () =>
        getContext().db.outboxEvent.updateMany({
          where: { jobName: 'meta.lead_process' },
          data: { sentAt: new Date() },
        }),
      );
      expect(await leadsOf(b)).toEqual([]);
      const event = await system(b, () => getContext().db.webhookEvent.findFirstOrThrow());
      expect(event).toMatchObject({ status: 'failed', error: 'SERVICE_UNAVAILABLE' });
      // The form's list is down too: its turn is not used up.
      await nextRound(b, { [`${FORM_ID}/leads`]: fixture('error-server') });
      expect(await leadsOf(b)).toEqual([]);
      const list = structuredClone(fixture('form-leads'));
      (list.body as { data: unknown[] }).data = [fixture('lead').body];
      await nextRound(b, { [`${FORM_ID}/leads`]: list });
      expect((await leadsOf(b)).map((l) => [l.metaLeadId, l.via])).toEqual([
        [LEAD_ID, 'safety_net'],
      ]);
    } finally {
      h.clock.now = start;
    }
  }, 45_000);

  it('Meta refuses the Page: the connection is checked at once, the Owner is told, no lead is lost', async () => {
    const b = await readyBusiness();
    const start = h.clock.now;
    try {
      // Some hours after the connect: the daily check is still far away.
      h.clock.now = new Date(start.getTime() + 5 * 60 * 60_000);
      const planned = (await healthTask(b)).runAt.getTime();
      expect(planned).toBeGreaterThan(h.clock.now.getTime() + 60 * 60_000);
      const invalid = fixture('error-token-invalid');
      const revoked = {
        [LEAD_ID]: invalid,
        [`${FORM_ID}/leads`]: invalid,
        debug_token: fixture('debug-token-invalid'),
      };
      meta.setRoutes(b.routes(revoked));
      expect((await postWebhook(webhookBody(b.pageId))).status).toBe(200);
      await drain();
      await drain();
      expect(await leadsOf(b)).toEqual([]);
      const view = metaConnectionSchema.parse((await b.get('/connections/meta')).body);
      expect(view.status).toBe('needs_reconnect');
      const notices = async (as: TestUser) =>
        notificationListSchema
          .parse((await b.get('/notifications?limit=100', as)).body)
          .data.filter((n) => n.type === 'meta.connection_needs_reconnect');
      expect(await notices(b.owner)).toHaveLength(1);
      expect(await notices(b.editor)).toEqual([]);

      // The Owner reconnects: the safety net brings the lead.
      meta.setRoutes(b.routes());
      const again = await b.post('/connections/meta/start', {});
      const state = new URL((again.body as { url: string }).url).searchParams.get('state') ?? '';
      const done = await b.post('/connections/meta/complete', { code: 'AQBrecordedCode', state });
      expect(metaConnectionSchema.parse(done.body).status).toBe('active');
      const list = structuredClone(fixture('form-leads'));
      (list.body as { data: unknown[] }).data = [fixture('lead').body];
      await nextRound(b, { [`${FORM_ID}/leads`]: list });
      expect((await leadsOf(b)).map((l) => l.metaLeadId)).toEqual([LEAD_ID]);
    } finally {
      h.clock.now = start;
    }
  }, 60_000);
});

describe('the safety net rotation (day 17)', () => {
  it('takes the least recently checked forms, so every form is checked across runs', async () => {
    const b = await readyBusiness();
    const start = h.clock.now;
    // 45 more forms on the Page: one never has leads, one had its last lead long ago.
    const ids = Array.from({ length: 45 }, (_, i) => String(4_002_000_000 + i));
    await system(b, () =>
      getContext().db.leadForm.createMany({
        data: ids.map((metaFormId, i) => ({
          businessId: b.id,
          metaFormId,
          pageExternalId: b.pageId,
          name: `Form ${metaFormId}`,
          origin: 'meta' as const,
          createdByType: 'system' as const,
          createdAt: new Date(start.getTime() - 200 * 24 * 60 * 60_000),
          ...(i === 0 ? { lastLeadAt: new Date(start.getTime() - 90 * 24 * 60 * 60_000) } : {}),
        })),
      }),
    );
    const refused = ids[3] ?? '';
    const empty = { status: 200, body: { data: [] } };
    const routes = {
      ...Object.fromEntries(ids.map((id) => [`${id}/leads`, empty])),
      [`${FORM_ID}/leads`]: empty,
      // Meta refuses this one every time: it must not hold up the others.
      [`${refused}/leads`]: fixture('error-permission'),
    };
    const logger = createLogger({ level: 'silent' });
    const runOnce = async () => {
      meta.setRoutes(b.routes(routes));
      await system(b, () => meta.leads.safetyNet({ taskId: undefined, logger }));
      return meta
        .urls()
        .filter((u) => u.pathname.endsWith('/leads'))
        .map((u) => u.pathname.split('/').at(-2) ?? '');
    };
    try {
      const runs: string[][] = [];
      for (let i = 1; i <= 5; i += 1) {
        h.clock.now = new Date(start.getTime() + i * 15 * 60_000);
        runs.push(await runOnce());
      }
      // Bounded: never more than 20 forms in one run.
      expect(runs.map((forms) => forms.length)).toEqual([20, 20, 20, 20, 20]);
      // 46 forms: all of them within three runs, and nobody twice before everybody once.
      expect(new Set(runs.slice(0, 3).flat())).toEqual(new Set([...ids, FORM_ID]));
      expect(new Set(runs.slice(0, 2).flat()).size).toBe(40);
      // The next round starts again with those checked longest ago.
      expect(runs[2]?.slice(6)).toEqual(runs[0]?.slice(0, 14));
      const row = await system(b, () =>
        getContext().db.leadForm.findFirstOrThrow({ where: { metaFormId: refused } }),
      );
      // Its turns were taken, but nothing was read, so the next good read starts where it left off.
      expect(row.lastCheckedAt).not.toBeNull();
      expect(row.leadsCheckedAt).toBeNull();
    } finally {
      h.clock.now = start;
    }
  });

  it('stops at an outage without using up the turns of the forms it did not read', async () => {
    const b = await readyBusiness();
    meta.setRoutes(b.routes({ [`${FORM_ID}/leads`]: fixture('error-server') }));
    await system(b, () =>
      meta.leads.safetyNet({ taskId: undefined, logger: createLogger({ level: 'silent' }) }),
    );
    const row = await system(b, () =>
      getContext().db.leadForm.findFirstOrThrow({ where: { metaFormId: FORM_ID } }),
    );
    expect(row.lastCheckedAt).toBeNull();
  });
});

describe('a returning lead (day 17)', () => {
  const cases = [
    { status: 'lost', after: 'new', title: 'A lost lead enquired again' },
    { status: 'customer', after: 'customer', title: 'An existing customer enquired' },
    { status: 'contacted', after: 'contacted', title: 'New lead from Facebook' },
    { status: 'new', after: 'new', title: 'New lead from Facebook' },
  ] as const;
  it.each(cases)('$status becomes $after', async ({ status, after, title }) => {
    const b = await readyBusiness();
    const made = await b.post('/contacts', { name: 'Asha R', phone: '98400 77777' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const contactId = (made.body as { id: string }).id;
    if (status !== 'new') {
      const set = await request(h.app)
        .put(`/api/v1/businesses/${b.id}/contacts/${contactId}/lead-status`)
        .set('Authorization', `Bearer ${b.owner.token}`)
        .send({
          status,
          ...(status === 'customer'
            ? { customerValue: { amountMinor: 150000, currency: 'INR' } }
            : {}),
        });
      expect(set.status, JSON.stringify(set.body)).toBe(200);
    }
    meta.setRoutes(b.routes());
    expect((await postWebhook(webhookBody(b.pageId))).status).toBe(200);
    await drain();

    const contact = (await b.get(`/contacts/${contactId}`)).body as { leadStatus: string };
    expect(contact.leadStatus).toBe(after);
    const timeline = contactTimelineSchema.parse(
      (await b.get(`/contacts/${contactId}/timeline?limit=100`)).body,
    ).data;
    // Always the lead itself, with the form and the campaign it came from.
    expect(timeline.find((e) => e.type === 'ad_lead.received')?.data).toMatchObject({
      formName: 'Free dental check-up',
      metaCampaignId: expect.stringMatching(/^\d+$/) as unknown,
      outcome: 'matched',
      previousLeadStatus: status,
    });
    const reopened = timeline.filter(
      (e) => e.type === 'lead_status.changed' && e.actor.type === 'system',
    );
    const logged = (await activity(b, 'contact.lead_status_changed')).filter(
      (entry) => entry.actor.type === 'system',
    );
    if (status === 'lost') {
      expect(reopened).toEqual([
        expect.objectContaining({
          reason: 'Re-enquired',
          data: { from: 'lost', to: 'new', cause: 're_enquired' },
        }),
      ]);
      expect(logged).toEqual([
        expect.objectContaining({
          metadata: { from: 'lost', to: 'new', cause: 're_enquired', source: 'ad_lead' },
        }),
      ]);
    } else {
      expect(reopened).toEqual([]);
      expect(logged).toEqual([]);
    }
    const notices = notificationListSchema.parse((await b.get('/notifications')).body).data;
    const notice = notices.find((n) => n.type === 'lead.new');
    expect(notice?.title).toBe(title);
    for (const personal of PERSON) {
      expect(`${notice?.title ?? ''} ${notice?.body ?? ''}`).not.toContain(personal);
    }
  });
});

describe('logs', () => {
  it('never hold lead answers or personal data', () => {
    expect(h.logs.length).toBeGreaterThan(0);
    const text = h.logs.join('\n');
    for (const personal of [...PERSON, ANSWER, TEST_PAGE_TOKEN, WHATSAPP_WORDING]) {
      expect(text).not.toContain(personal);
    }
  });
});

describe('the instant reply to a Meta lead (Week 7, D44)', () => {
  it('webhook → lead.received → one WhatsApp message, a timeline entry and the reply time; a repeat sends nothing', async () => {
    const b = await readyBusiness();
    const raw = webhookBody(b.pageId);
    const sentBefore = whatsapp.sent.length;
    expect((await postWebhook(raw)).status).toBe(200);
    await drain();
    await h.deliverEmails();
    const [lead] = leadListSchema.parse((await b.get('/leads')).body).data;
    const contactId = lead?.contact?.id ?? '';
    // Consent was given for WhatsApp only (fixtures/lead.json).
    expect(whatsapp.sent.slice(sentBefore)).toMatchObject([{ leadId: lead?.id, contactId }]);
    expect(email.calls.some((call) => call.contactId === contactId)).toBe(false);

    const reply = await system(b, () => getContext().db.leadReply.findFirstOrThrow());
    expect(reply).toMatchObject({ leadId: lead?.id, status: 'sent', channel: 'whatsapp' });
    expect(reply.firstAttemptMs).not.toBeNull();
    const entries = contactTimelineSchema.parse(
      (await b.get(`/contacts/${contactId}/timeline`)).body,
    ).data;
    expect(entries.find((e) => e.type === 'lead.reply_sent')?.data).toEqual({
      leadId: lead?.id,
      channel: 'whatsapp',
    });
    expect(await activity(b, 'contact.lead_reply_sent')).toHaveLength(1);

    // Meta sends the same lead again, and the relay the same event.
    expect((await postWebhook(raw)).status).toBe(200);
    await system(b, () =>
      getContext().db.outboxEvent.updateMany({
        where: { jobName: { in: ['lead.received', 'event.deliver'] } },
        data: { sentAt: null },
      }),
    );
    await drain();
    await h.deliverEmails();
    expect(whatsapp.sent).toHaveLength(sentBefore + 1);
    // One alert each for the Owner and the Admin, although two places write it.
    const alerts = await system(b, () =>
      getContext().db.notification.count({ where: { type: 'lead.new' } }),
    );
    expect(alerts).toBe(2);
  });
});
