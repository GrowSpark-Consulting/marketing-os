/**
 * Ad account and Page sync (Week 3 plan day 15; D23, day 15 section) against recorded Meta
 * responses, never live calls:
 * - Refresh and the daily check run the same code and write the same rows (unique Meta IDs, no
 *   duplicates), with the day 13/15 ad account fields and the Page's lead-webhook placeholder;
 * - an ad account whose "can run ads" changes is logged, and Owners are notified once when a
 *   selected one can no longer run ads (never as a daily repeat);
 * - the daily check (a hidden system task) clears a default that can no longer be used: logged,
 *   Owners notified;
 * - Page tokens go to the vault only (kind meta_page), are written only when they change (no email
 *   alert), and are revoked when the Page is gone, on disconnect and on Meta's deauthorise.
 */
import { randomInt } from 'node:crypto';
import {
  connectedAssetsSchema,
  metaConnectionSchema,
  metaDefaultsSchema,
  notificationListSchema,
  scheduledTaskListSchema,
  startMetaConnectionResponseSchema,
  type ActivityList,
  type ConnectedAssets,
} from '@marketing-os/contracts';
import { signRequestForTest } from '@marketing-os/connector-meta';
import {
  fixture,
  TEST_APP_SECRET,
  TEST_PAGE_TOKEN,
  TEST_TOKEN,
  type Recorded,
} from '@marketing-os/connector-meta/testing';
import { asSystemIn } from '@marketing-os/gateway';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, type TestUser } from '../test/accounts-harness.js';

// Connects far more often than the per-user limit allows; the limits are tested elsewhere.
const h = createHarness({
  meta: true,
  capture: true,
  rateLimits: { hit: () => Promise.resolve({ count: 1, resetMs: 60_000 }) },
});
const meta = (() => {
  if (h.meta === undefined) throw new Error('meta harness missing');
  return h.meta;
})();

afterAll(() => h.close());

/** A rotated Page token Meta may hand out later. Meta-shaped, so the scrubbers recognise it. */
const ROTATED_PAGE_TOKEN = 'EAAtestPageTokenRotated9876543210fedcbaFEDCBA';

/** Every response body, to check that no token leaves the server. */
const bodies: string[] = [];
function keep<T extends { body: unknown; text?: string }>(res: T): T {
  bodies.push(typeof res.text === 'string' ? res.text : JSON.stringify(res.body));
  return res;
}

const debugTokenWithoutPages: Recorded = (() => {
  const recorded = fixture('debug-token');
  const body = structuredClone(recorded.body) as {
    data: { granular_scopes: { scope: string; target_ids: string[] }[] };
  };
  for (const scope of body.data.granular_scopes) {
    if (scope.scope === 'pages_show_list') scope.target_ids = [];
  }
  return { ...recorded, body };
})();

/** The main ad account (1001001001), now disabled by Meta (the recorded one is the other account). */
const mainAccountDisabled: Recorded = (() => {
  const recorded = fixture('ad-account-disabled');
  return {
    ...recorded,
    body: {
      ...(recorded.body as Record<string, unknown>),
      id: 'act_1001001001',
      account_id: '1001001001',
      name: 'Sunrise Dental Ads',
    },
  };
})();

interface Business {
  id: string;
  owner: TestUser;
  admin: TestUser;
  metaUserId: string;
  /** Recorded Meta responses for this business (a fresh copy, with overrides). */
  routes(overrides?: Record<string, Recorded | Recorded[]>): Record<string, Recorded | Recorded[]>;
  get(path: string, as?: TestUser): request.Test;
}

let count = 0;

/** A business with an Owner and an Admin, connected to Facebook. */
async function connectedBusiness(): Promise<Business> {
  count += 1;
  const owner = h.user(`sync-owner-${count}`);
  const admin = h.user(`sync-admin-${count}`);
  const id = (await h.createBusiness(owner, `Sync Co ${count}`)).id;
  await h.addMember(id, owner, admin, 'admin');
  // Meta's app-scoped user ID: one per business, so a deauthorise reaches only this one.
  const metaUserId = `8${String(randomInt(100_000_000_000, 999_999_999_999))}`;
  const business: Business = {
    id,
    owner,
    admin,
    metaUserId,
    routes: (overrides = {}) => ({
      'oauth/access_token': fixture('oauth-exchange'),
      debug_token: fixture('debug-token'),
      'me/permissions': fixture('permissions-all'),
      me: { status: 200, body: { id: metaUserId, client_business_id: '9876543210' } },
      '9876543210': fixture('business'),
      act_1001001001: fixture('ad-account-active'),
      act_1001001002: fixture('ad-account-disabled'),
      // Keyed by cursor, so every sync reads both pages.
      'act_1001001001/adspixels': fixture('adspixels-page1'),
      'act_1001001001/adspixels?after=QVFIUnZ': fixture('adspixels-page2'),
      'act_1001001002/adspixels': fixture('adspixels-empty'),
      'act_1001001001/promote_pages': fixture('promote-pages'),
      'act_1001001002/promote_pages': fixture('error-permission'),
      '2001001001': fixture('page'),
      '2001001001?fields=access_token': fixture('page-token'),
      '3001001001': fixture('ig-user'),
      ...overrides,
    }),
    get: (path, as = owner) =>
      request(h.app)
        .get(`/api/v1/businesses/${id}${path}`)
        .set('Authorization', `Bearer ${as.token}`),
  };
  meta.setRoutes(business.routes());
  const started = keep(
    await request(h.app)
      .post(`/api/v1/businesses/${id}/connections/meta/start`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({}),
  );
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  const state =
    new URL(startMetaConnectionResponseSchema.parse(started.body).url).searchParams.get('state') ??
    '';
  const completed = keep(
    await request(h.app)
      .post(`/api/v1/businesses/${id}/connections/meta/complete`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ code: 'AQBrecordedCode', state }),
  );
  expect(completed.status, JSON.stringify(completed.body)).toBe(200);
  expect(metaConnectionSchema.parse(completed.body).status).toBe('active');
  await h.deliverEmails();
  return business;
}

async function assetsOf(b: Business): Promise<ConnectedAssets> {
  const res = keep(await b.get('/connections/meta/assets'));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return connectedAssetsSchema.parse(res.body);
}

/** Refresh (an Admin clicks it), with these recorded responses; the sync job runs. */
async function refresh(b: Business, overrides: Record<string, Recorded | Recorded[]> = {}) {
  meta.setRoutes(b.routes(overrides));
  const res = keep(
    await request(h.app)
      .post(`/api/v1/businesses/${b.id}/connections/meta/assets/refresh`)
      .set('Authorization', `Bearer ${b.admin.token}`)
      .send({}),
  );
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  await h.deliverEmails();
  expect((await assetsOf(b)).syncing).toBe(false);
}

/** Selects the main ad account and the Page and makes them the defaults. */
async function selectAndDefault(b: Business) {
  const list = await assetsOf(b);
  const adAccountId = list.assets.find((a) => a.externalId === '1001001001')?.id ?? '';
  const pageId = list.assets.find((a) => a.kind === 'page')?.id ?? '';
  const selection = keep(
    await request(h.app)
      .put(`/api/v1/businesses/${b.id}/connections/meta/assets/selection`)
      .set('Authorization', `Bearer ${b.owner.token}`)
      .send({ assetIds: [adAccountId, pageId] }),
  );
  expect(selection.status, JSON.stringify(selection.body)).toBe(200);
  const defaults = keep(
    await request(h.app)
      .put(`/api/v1/businesses/${b.id}/connections/meta/defaults`)
      .set('Authorization', `Bearer ${b.admin.token}`)
      .send({ adAccountId, pageId }),
  );
  expect(defaults.status, JSON.stringify(defaults.body)).toBe(200);
  return { adAccountId, pageId };
}

async function activity(b: Business, action: string) {
  const res = await b.get(`/activity?action=${action}&limit=100`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as ActivityList).data;
}

async function notifications(b: Business, as: TestUser, type: string) {
  const res = await b.get('/notifications?limit=100', as);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return notificationListSchema.parse(res.body).data.filter((n) => n.type === type);
}

/** The Page tokens in the vault that are not revoked (read as the system, never through the API). */
async function pageTokens(b: Business) {
  const list = await asSystemIn(h.database, b.id, 'test-page-tokens', () =>
    meta.vault.list({ kind: 'meta_page', limit: 100 }),
  );
  return list.data.filter((info) => info.status !== 'revoked');
}

const pageTokenValue = (b: Business, secretId: string) =>
  asSystemIn(h.database, b.id, 'test-page-token', () => meta.vault.get(secretId));

describe('Refresh and the daily check write the same rows', () => {
  it('a second sync keeps every row (no duplicates), with the ad account fields and the Page placeholder', async () => {
    const b = await connectedBusiness();
    const first = await assetsOf(b);
    await refresh(b);
    const second = await assetsOf(b);
    expect(second.assets.map((a) => a.id).sort()).toEqual(first.assets.map((a) => a.id).sort());
    const keys = second.assets.map((a) => `${a.kind}:${a.externalId}`);
    expect(new Set(keys).size).toBe(keys.length);

    expect(second.assets.find((a) => a.externalId === '1001001001')).toMatchObject({
      kind: 'ad_account',
      accountStatus: 'active',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      hasPaymentMethod: true,
      spendCap: null,
      amountSpent: { amountMinor: 1_250_000, currency: 'INR' },
      pixelExternalIds: ['4001001001', '4001001002'],
      linkedPageExternalIds: ['2001001001'],
      canRunAds: true,
      cannotRunReason: null,
      metaReasonText: null,
      nextStep: null,
      lastCheckedAt: expect.any(String) as string,
    });
    expect(second.assets.find((a) => a.kind === 'page')).toMatchObject({
      externalId: '2001001001',
      instagramAccountExternalId: '3001001001',
      leadWebhookStatus: 'not_subscribed',
    });
    // Nothing changed: no status change was logged.
    expect(await activity(b, 'meta.ad_account_status_changed')).toEqual([]);
  });
});

describe('an ad account that can no longer run ads', () => {
  it('is logged and the Owners are told once; a repeat sync tells nobody again', async () => {
    const b = await connectedBusiness();
    const { adAccountId, pageId } = await selectAndDefault(b);

    // Meta: the account has no payment method any more (still usable, cannot run ads).
    const noPayment = { act_1001001001: fixture('ad-account-no-payment') };
    await refresh(b, noPayment);
    const changes = await activity(b, 'meta.ad_account_status_changed');
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      actor: { type: 'system' },
      entity: { type: 'connected_asset', id: adAccountId },
      metadata: {
        externalId: '1001001001',
        canRunAds: false,
        cannotRunReason: 'no_payment_method',
        from: { canRunAds: true, cannotRunReason: null },
      },
    });
    const told = await notifications(b, b.owner, 'meta.ad_account_cannot_run');
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({
      entity: { type: 'connected_asset', id: adAccountId },
      link: `/b/${b.id}/settings/connections`,
    });
    // Owners only.
    expect(await notifications(b, b.admin, 'meta.ad_account_cannot_run')).toEqual([]);

    // The same state again (the daily check, a Refresh): nothing new.
    await refresh(b, noPayment);
    expect(await activity(b, 'meta.ad_account_status_changed')).toHaveLength(1);
    expect(await notifications(b, b.owner, 'meta.ad_account_cannot_run')).toHaveLength(1);
    // Still usable: the defaults stay.
    expect(metaDefaultsSchema.parse((await b.get('/connections/meta/defaults')).body)).toEqual({
      adAccountId,
      pageId,
    });

    // Fixed on Meta's side: the change back is logged; nobody is notified.
    await refresh(b);
    const all = await activity(b, 'meta.ad_account_status_changed');
    expect(all).toHaveLength(2);
    expect(all[0]?.metadata).toMatchObject({ canRunAds: true, cannotRunReason: null });
    expect(await notifications(b, b.owner, 'meta.ad_account_cannot_run')).toHaveLength(1);
  });
});

describe('the daily check', () => {
  it('runs the same sync as Refresh, clears a default that can no longer be used (logged, Owners told), and schedules the next check', async () => {
    const b = await connectedBusiness();
    const before = await assetsOf(b);
    const { adAccountId, pageId } = await selectAndDefault(b);

    // The daily check is a hidden system task.
    const visible = scheduledTaskListSchema.parse((await b.get('/scheduled-tasks?limit=100')).body);
    expect(visible.data.filter((t) => t.kind === 'meta.token_health')).toEqual([]);
    const system = scheduledTaskListSchema.parse(
      (await b.get('/scheduled-tasks?includeSystem=true&limit=100')).body,
    );
    expect(system.data.filter((t) => t.kind === 'meta.token_health')).toEqual([
      expect.objectContaining({
        title: 'Check the Facebook connection and ad accounts',
        status: 'scheduled',
        system: true,
      }),
    ]);

    // Meta disabled the default ad account; the daily check runs a day later.
    meta.setRoutes(b.routes({ act_1001001001: mainAccountDisabled }));
    const start = h.clock.now;
    try {
      h.clock.now = new Date(start.getTime() + 25 * 60 * 60_000);
      await h.deliverEmails();
    } finally {
      h.clock.now = start;
    }

    const after = await assetsOf(b);
    expect(after.assets.map((a) => a.id).sort()).toEqual(before.assets.map((a) => a.id).sort());
    expect(after.assets.find((a) => a.id === adAccountId)).toMatchObject({
      usable: false,
      selected: false,
      canRunAds: false,
      cannotRunReason: 'disabled',
    });
    expect(metaDefaultsSchema.parse((await b.get('/connections/meta/defaults')).body)).toEqual({
      adAccountId: null,
      pageId,
    });
    const cleared = await activity(b, 'meta.defaults_changed');
    expect(cleared[0]).toMatchObject({
      actor: { type: 'system' },
      metadata: { cleared: ['defaultAdAccountId'], cause: 'no_longer_usable' },
    });
    const told = await notifications(b, b.owner, 'meta.default_cleared');
    expect(told).toHaveLength(1);
    expect(told[0]?.title).toBe('The default ad account was cleared');
    expect(await notifications(b, b.owner, 'meta.ad_account_cannot_run')).toHaveLength(1);

    const tasks = scheduledTaskListSchema
      .parse((await b.get('/scheduled-tasks?includeSystem=true&limit=100')).body)
      .data.filter((t) => t.kind === 'meta.token_health');
    expect(tasks.map((t) => t.status).sort()).toEqual(['done', 'scheduled']);
  });
});

describe('Page tokens', () => {
  it('go to the vault only; unchanged tokens are not re-written; changed ones replace the old one without an email', async () => {
    const b = await connectedBusiness();
    const stored = await pageTokens(b);
    expect(stored).toEqual([
      expect.objectContaining({ kind: 'meta_page', provider: 'meta', externalRef: '2001001001' }),
    ]);
    const secretId = stored[0]?.id ?? '';
    expect(await pageTokenValue(b, secretId)).toBe(TEST_PAGE_TOKEN);
    const created = (await activity(b, 'secret.created')).filter(
      (e) => e.metadata.kind === 'meta_page',
    );
    expect(created).toHaveLength(1);

    // The same token again: nothing is written.
    await refresh(b);
    expect((await pageTokens(b)).map((t) => [t.id, t.updatedAt.getTime()])).toEqual([
      [secretId, stored[0]?.updatedAt.getTime()],
    ]);
    expect(
      (await activity(b, 'secret.replaced')).filter((e) => e.metadata.kind === 'meta_page'),
    ).toEqual([]);

    // Meta hands out a new token: it replaces the old one, logged, and no email alert.
    const emailsBefore = h.emails.filter((m) => m.to === b.owner.email).length;
    await refresh(b, {
      '2001001001?fields=access_token': {
        status: 200,
        body: { id: '2001001001', access_token: ROTATED_PAGE_TOKEN },
      },
    });
    const now = await pageTokens(b);
    expect(now).toHaveLength(1);
    expect(await pageTokenValue(b, now[0]?.id ?? '')).toBe(ROTATED_PAGE_TOKEN);
    expect(
      (await activity(b, 'secret.replaced')).filter((e) => e.metadata.kind === 'meta_page'),
    ).toHaveLength(1);
    await h.deliverEmails();
    expect(h.emails.filter((m) => m.to === b.owner.email)).toHaveLength(emailsBefore);
  });

  it('a Page no longer shared is removed with its token', async () => {
    const b = await connectedBusiness();
    expect(await pageTokens(b)).toHaveLength(1);
    await refresh(b, { debug_token: debugTokenWithoutPages });
    expect((await assetsOf(b)).assets.filter((a) => a.kind === 'page')).toEqual([]);
    expect(await pageTokens(b)).toEqual([]);
    expect(
      (await activity(b, 'secret.revoked')).filter((e) => e.metadata.kind === 'meta_page'),
    ).toHaveLength(1);
  });

  it('a Page Meta gives no token for is skipped (no error, nothing stored)', async () => {
    const b = await connectedBusiness();
    await refresh(b, { '2001001001?fields=access_token': fixture('error-permission') });
    // The earlier token (from the connect) is kept; nothing failed.
    expect(await pageTokens(b)).toHaveLength(1);
    expect((await assetsOf(b)).assets.some((a) => a.kind === 'page')).toBe(true);
  });

  it('are revoked on disconnect and on Meta’s deauthorise', async () => {
    const b = await connectedBusiness();
    expect(await pageTokens(b)).toHaveLength(1);
    const res = keep(
      await request(h.app)
        .delete(`/api/v1/businesses/${b.id}/connections/meta`)
        .set('Authorization', `Bearer ${b.owner.token}`),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await pageTokens(b)).toEqual([]);

    const c = await connectedBusiness();
    expect(await pageTokens(c)).toHaveLength(1);
    const deauthorize = await request(h.app)
      .post('/api/v1/connections/meta/deauthorize')
      .type('form')
      .send({
        signed_request: signRequestForTest(
          { algorithm: 'HMAC-SHA256', issued_at: 1_766_500_000, user_id: c.metaUserId },
          TEST_APP_SECRET,
        ),
      });
    expect(deauthorize.status, JSON.stringify(deauthorize.body)).toBe(200);
    await h.deliverEmails();
    expect(await pageTokens(c)).toEqual([]);
  });
});

describe('no token leaves the server', () => {
  it('neither the system user token nor a Page token is in any response, log line, Sentry report or email', () => {
    const everything = [
      ...bodies,
      ...h.logs,
      ...h.reported.map((r) => `${String(r.error)} ${JSON.stringify(r.context)}`),
      ...h.emails.map((m) => JSON.stringify(m)),
    ];
    expect(everything.length).toBeGreaterThan(10);
    for (const text of everything) {
      expect(text).not.toContain(TEST_TOKEN);
      expect(text).not.toContain(TEST_PAGE_TOKEN);
      expect(text).not.toContain(ROTATED_PAGE_TOKEN);
      expect(text).not.toContain(TEST_APP_SECRET);
    }
  });
});
