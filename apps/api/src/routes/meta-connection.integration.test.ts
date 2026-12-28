/**
 * Connect with Facebook (Week 2 plan day 13; D23) against recorded Meta responses (no live calls):
 * every route's success, invalid input, wrong role, no recent sign-in (403 reauth_required) and
 * another business (404); the state (reused, expired, foreign, concurrent completes), missing
 * permissions, disconnect (vault + defaults), defaults rules, Refresh, Meta's callbacks (bad
 * signature, idempotent deletion, deauthorise) and that the token appears in no response, log line,
 * Sentry report or email.
 */
import {
  connectedAssetsSchema,
  dashboardSummarySchema,
  metaConnectionSchema,
  metaDataDeletionStatusSchema,
  metaDefaultsSchema,
  startMetaConnectionResponseSchema,
  type ConnectedAssets,
  type MetaConnection,
} from '@marketing-os/contracts';
import { signRequestForTest } from '@marketing-os/connector-meta';
import {
  fixture,
  TEST_APP_SECRET,
  TEST_TOKEN,
  type Recorded,
} from '@marketing-os/connector-meta/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

// This file starts and completes far more connects than the per-user limit (RATE_LIMITS.metaConnect)
// allows; the limits themselves are tested in auth/rate-limit tests.
const h = createHarness({
  meta: true,
  capture: true,
  rateLimits: { hit: () => Promise.resolve({ count: 1, resetMs: 60_000 }) },
});
const meta = (() => {
  if (h.meta === undefined) throw new Error('meta harness missing');
  return h.meta;
})();
const owner = h.user('owner');
const admin = h.user('admin');
const editor = h.user('editor');
const viewer = h.user('viewer');
const outsider = h.user('outsider');
let businessId = '';
let otherBusinessId = '';

/** Every response body, to check that the token never leaves the server. */
const bodies: string[] = [];
const auth = (u: TestUser, token = u.token) => ({ Authorization: `Bearer ${token}` });
const base = (id = businessId) => `/api/v1/businesses/${id}/connections/meta`;

function keep<T extends { body: unknown; text?: string }>(res: T): T {
  bodies.push(typeof res.text === 'string' ? res.text : JSON.stringify(res.body));
  return res;
}

/** Meta's app-scoped ID of the system user, unique per run so other runs' rows never match. */
const metaUserId = `7${String(Date.now()).slice(-12)}`;

function connectRoutes(
  overrides: Record<string, Recorded | Recorded[]> = {},
): Record<string, Recorded | Recorded[]> {
  return {
    'oauth/access_token': fixture('oauth-exchange'),
    debug_token: fixture('debug-token'),
    'me/permissions': fixture('permissions-all'),
    me: { status: 200, body: { id: metaUserId, client_business_id: '9876543210' } },
    '9876543210': fixture('business'),
    act_1001001001: fixture('ad-account-active'),
    act_1001001002: fixture('ad-account-disabled'),
    'act_1001001001/adspixels': [fixture('adspixels-page1'), fixture('adspixels-page2')],
    'act_1001001002/adspixels': fixture('adspixels-empty'),
    'act_1001001001/promote_pages': fixture('promote-pages'),
    'act_1001001002/promote_pages': fixture('error-permission'),
    '2001001001': fixture('page'),
    '3001001001': fixture('ig-user'),
    ...overrides,
  };
}

async function start(u: TestUser = owner, id = businessId): Promise<string> {
  const res = keep(
    await request(h.app)
      .post(`${base(id)}/start`)
      .set(auth(u))
      .send({}),
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const url = new URL(startMetaConnectionResponseSchema.parse(res.body).url);
  return url.searchParams.get('state') ?? '';
}

async function complete(state: string, u: TestUser = owner, id = businessId) {
  return keep(
    await request(h.app)
      .post(`${base(id)}/complete`)
      .set(auth(u))
      .send({ code: 'AQBrecordedCode', state }),
  );
}

async function connect(overrides: Record<string, Recorded | Recorded[]> = {}) {
  meta.setRoutes(connectRoutes(overrides));
  const res = await complete(await start());
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return metaConnectionSchema.parse(res.body);
}

/** The dashboard's "Connect Facebook" next step, as any member sees it. */
async function facebookStepDone(): Promise<boolean | undefined> {
  const res = await request(h.app)
    .get(`/api/v1/businesses/${businessId}/dashboard/summary`)
    .set(auth(viewer));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return dashboardSummarySchema.parse(res.body).nextSteps.find((s) => s.id === 'connect_facebook')
    ?.done;
}

async function assets(u: TestUser = viewer): Promise<ConnectedAssets> {
  const res = keep(await request(h.app).get(`${base()}/assets`).set(auth(u)));
  expect(res.status).toBe(200);
  return connectedAssetsSchema.parse(res.body);
}

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Meta Co')).id;
  otherBusinessId = (await h.createBusiness(outsider, 'Other Meta Co')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
});

afterAll(() => h.close());

describe('GET …/connections/meta', () => {
  it('the dashboard step "Connect Facebook" is not done before a connect', async () => {
    expect(await facebookStepDone()).toBe(false);
  });

  it('is not_connected before a connect, for any member', async () => {
    const res = keep(await request(h.app).get(base()).set(auth(viewer)));
    expect(res.status).toBe(200);
    expect(metaConnectionSchema.parse(res.body).status).toBe('not_connected');
  });

  it("is 404 for another business's member", async () => {
    expectError(await request(h.app).get(base()).set(auth(outsider)), 404, 'NOT_FOUND');
  });
});

describe('POST …/connections/meta/start', () => {
  it("returns Meta's login address with a 43-character state, the config ID and the callback", async () => {
    const res = keep(await request(h.app).post(`${base()}/start`).set(auth(owner)).send({}));
    expect(res.status).toBe(200);
    const body = startMetaConnectionResponseSchema.parse(res.body);
    const url = new URL(body.url);
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v27.0/dialog/oauth');
    expect(url.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('config_id')).toBe('999888777666555');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('redirect_uri')).toBe('http://app.test/connections/meta/callback');
    expect(new Date(body.expiresAt).getTime() - h.clock.now.getTime()).toBe(10 * 60_000);
  });

  it('refuses an unknown body field (400)', async () => {
    expectError(
      await request(h.app).post(`${base()}/start`).set(auth(owner)).send({ extra: 1 }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('is Owner only (403 role_not_allowed for an Admin)', async () => {
    expectError(
      await request(h.app).post(`${base()}/start`).set(auth(admin)).send({}),
      403,
      'FORBIDDEN',
      'role_not_allowed',
    );
  });

  it('needs a recent sign-in (403 reauth_required)', async () => {
    expectError(
      await request(h.app).post(`${base()}/start`).set(auth(owner, owner.staleToken)).send({}),
      403,
      'FORBIDDEN',
      'reauth_required',
    );
  });

  it('is 404 for another business', async () => {
    expectError(
      await request(h.app)
        .post(`${base(otherBusinessId)}/start`)
        .set(auth(owner))
        .send({}),
      404,
      'NOT_FOUND',
    );
  });
});

describe('POST …/connections/meta/complete: the state', () => {
  it('refuses a malformed state (400) before anything is used', async () => {
    expectError(
      await request(h.app)
        .post(`${base()}/complete`)
        .set(auth(owner))
        .send({ code: 'x', state: 'short' }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('refuses an unknown state (409 connect_state_invalid)', async () => {
    expectError(await complete('A'.repeat(43)), 409, 'CONFLICT', 'connect_state_invalid');
  });

  it('refuses an expired state', async () => {
    meta.setRoutes(connectRoutes());
    const state = await start();
    const real = h.clock.now;
    h.clock.now = new Date(real.getTime() + 10 * 60_000 + 1);
    try {
      expectError(await complete(state), 409, 'CONFLICT', 'connect_state_invalid');
    } finally {
      h.clock.now = real;
    }
    expect(meta.urls()).toHaveLength(0);
  });

  it("refuses another business's state", async () => {
    meta.setRoutes(connectRoutes());
    const foreign = await start(outsider, otherBusinessId);
    expectError(await complete(foreign), 409, 'CONFLICT', 'connect_state_invalid');
  });

  it('needs Owner and a recent sign-in, without using up the state', async () => {
    meta.setRoutes(connectRoutes());
    const state = await start();
    expectError(await complete(state, admin), 403, 'FORBIDDEN', 'role_not_allowed');
    const stale = keep(
      await request(h.app)
        .post(`${base()}/complete`)
        .set(auth(owner, owner.staleToken))
        .send({ code: 'AQBrecordedCode', state }),
    );
    expectError(stale, 403, 'FORBIDDEN', 'reauth_required');
    expectError(await complete(state, owner, otherBusinessId), 404, 'NOT_FOUND');
    // Still usable after the re-verification.
    const res = await complete(state);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it('two completes with the same state: exactly one wins', async () => {
    meta.setRoutes(connectRoutes());
    const state = await start();
    const results = await Promise.all([complete(state), complete(state)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('a used state cannot be used again', async () => {
    meta.setRoutes(connectRoutes());
    const state = await start();
    expect((await complete(state)).status).toBe(200);
    expectError(await complete(state), 409, 'CONFLICT', 'connect_state_invalid');
  });

  it('Meta refusing the code is 409 meta_code_rejected', async () => {
    meta.setRoutes(connectRoutes({ 'oauth/access_token': fixture('oauth-code-rejected') }));
    expectError(await complete(await start()), 409, 'CONFLICT', 'meta_code_rejected');
  });
});

describe('connect, reconnect and the assets', () => {
  let connection: MetaConnection;

  beforeAll(async () => {
    connection = await connect();
  });

  it('is active with the portfolio, and Owners get an email that only links into the app', async () => {
    expect(connection).toMatchObject({
      status: 'active',
      reconnectReason: null,
      missingPermissions: [],
      portfolio: { externalId: '9876543210', name: 'Sunrise Dental Portfolio' },
      connectedBy: { type: 'user' },
    });
    await h.deliverEmails();
    const alert = h.emails.filter((m) => m.to === owner.email).at(-1);
    expect(alert?.text).toContain('Facebook (Meta) account');
    expect(alert?.text).toContain(`/b/${businessId}/settings/connections`);
  });

  it('every Graph call carried appsecret_proof', () => {
    // The last connect's calls (setRoutes resets the list).
    const urls = meta.urls().filter((u) => !u.pathname.endsWith('/oauth/access_token'));
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.searchParams.get('appsecret_proof')).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('lists the assets with the ad account checks', async () => {
    const list = await assets();
    expect(list.syncing).toBe(false);
    expect(list.syncedAt).not.toBeNull();
    const disabled = list.assets.find((a) => a.externalId === '1001001002');
    expect(disabled).toMatchObject({
      kind: 'ad_account',
      usable: false,
      canRunAds: false,
      cannotRunReason: 'disabled',
    });
    expect(list.assets.map((a) => a.kind)).toEqual(
      expect.arrayContaining(['ad_account', 'page', 'instagram_account', 'pixel']),
    );
  });

  it('reconnect reuses the same connection', async () => {
    const before = await request(h.app).get(base()).set(auth(owner));
    h.clock.now = new Date(h.clock.now.getTime() + 60_000);
    const again = await connect();
    expect(again.status).toBe('active');
    expect(again.connectedAt).not.toBe(metaConnectionSchema.parse(before.body).connectedAt);
  });

  it('the dashboard step "Connect Facebook" is done while active or expiring', async () => {
    expect(await facebookStepDone()).toBe(true);
    const db = h.database.forBusiness(businessId);
    await db.connectedAccount.updateMany({
      where: { provider: 'meta' },
      data: { status: 'expiring' },
    });
    expect(await facebookStepDone()).toBe(true);
    await db.connectedAccount.updateMany({
      where: { provider: 'meta' },
      data: { status: 'active' },
    });
  });

  it('a missing permission makes it needs_reconnect with the list', async () => {
    const res = await connect({ 'me/permissions': fixture('permissions-missing') });
    expect(res).toMatchObject({
      status: 'needs_reconnect',
      reconnectReason: 'missing_permissions',
      // The recorded permissions predate instagram_basic, so it is missing too.
      missingPermissions: ['leads_retrieval', 'instagram_basic'],
    });
    // A connection that needs a reconnect is not "connected" on the dashboard.
    expect(await facebookStepDone()).toBe(false);
    await connect();
    expect(await facebookStepDone()).toBe(true);
  });
});

describe('selection and defaults', () => {
  let adAccountId = '';
  let pageId = '';
  let disabledId = '';
  let pixelId = '';

  beforeAll(async () => {
    await connect();
    const list = await assets();
    adAccountId = list.assets.find((a) => a.externalId === '1001001001')?.id ?? '';
    disabledId = list.assets.find((a) => a.externalId === '1001001002')?.id ?? '';
    pageId = list.assets.find((a) => a.kind === 'page')?.id ?? '';
    pixelId = list.assets.find((a) => a.kind === 'pixel')?.id ?? '';
  });

  const putSelection = (u: TestUser, assetIds: string[], token = u.token) =>
    request(h.app).put(`${base()}/assets/selection`).set(auth(u, token)).send({ assetIds });
  const putDefaults = (u: TestUser, body: object, id = businessId) =>
    request(h.app)
      .put(`${base(id)}/defaults`)
      .set(auth(u))
      .send(body);

  it('the selection is Owner + recent sign-in, validated, and 404 elsewhere', async () => {
    expectError(await putSelection(admin, [pageId]), 403, 'FORBIDDEN', 'role_not_allowed');
    expectError(
      await putSelection(owner, [pageId], owner.staleToken),
      403,
      'FORBIDDEN',
      'reauth_required',
    );
    expectError(await putSelection(owner, ['not-a-uuid']), 400, 'VALIDATION_ERROR');
    const unusable = await putSelection(owner, [disabledId]);
    expectError(unusable, 400, 'VALIDATION_ERROR');
    expect(JSON.stringify(unusable.body)).toContain('asset_not_usable');
    expectError(
      await request(h.app)
        .put(`${base(otherBusinessId)}/assets/selection`)
        .set(auth(owner))
        .send({ assetIds: [] }),
      404,
      'NOT_FOUND',
    );
    const ok = keep(await putSelection(owner, [adAccountId, pageId]));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('a default must be a selected, usable asset of the right kind', async () => {
    const wrongKind = await putDefaults(admin, { adAccountId: pageId, pageId: null });
    expectError(wrongKind, 400, 'VALIDATION_ERROR');
    expect(JSON.stringify(wrongKind.body)).toContain('wrong_kind');
    const notSelected = await putDefaults(admin, { adAccountId: null, pageId: pixelId });
    expectError(notSelected, 400, 'VALIDATION_ERROR');
    const unknown = await putDefaults(admin, {
      adAccountId: '0190a000-0000-7000-8000-000000000000',
      pageId: null,
    });
    expect(JSON.stringify(unknown.body)).toContain('unknown_asset');
    expectError(await putDefaults(admin, { adAccountId: 'x' }), 400, 'VALIDATION_ERROR');
  });

  it('Owner or Admin sets them; Editors cannot; any member reads them', async () => {
    expectError(
      await putDefaults(editor, { adAccountId, pageId }),
      403,
      'FORBIDDEN',
      'role_not_allowed',
    );
    const res = keep(await putDefaults(admin, { adAccountId, pageId }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const read = keep(await request(h.app).get(`${base()}/defaults`).set(auth(viewer)));
    expect(metaDefaultsSchema.parse(read.body)).toEqual({ adAccountId, pageId });
    expectError(
      await putDefaults(owner, { adAccountId: null, pageId: null }, otherBusinessId),
      404,
      'NOT_FOUND',
    );
    expectError(
      await request(h.app)
        .get(`${base(otherBusinessId)}/defaults`)
        .set(auth(owner)),
      404,
      'NOT_FOUND',
    );
  });

  it('deselecting the Page clears the default Page', async () => {
    expect((await putSelection(owner, [adAccountId])).status).toBe(200);
    const read = await request(h.app).get(`${base()}/defaults`).set(auth(viewer));
    expect(metaDefaultsSchema.parse(read.body)).toEqual({ adAccountId, pageId: null });
  });
});

describe('POST …/assets/refresh', () => {
  it('queues one sync job; syncing until it finishes; Editors cannot', async () => {
    meta.setRoutes(connectRoutes());
    expectError(
      await request(h.app).post(`${base()}/assets/refresh`).set(auth(editor)).send({}),
      403,
      'FORBIDDEN',
    );
    expectError(
      await request(h.app)
        .post(`${base(otherBusinessId)}/assets/refresh`)
        .set(auth(admin)),
      404,
      'NOT_FOUND',
    );
    const first = keep(await request(h.app).post(`${base()}/assets/refresh`).set(auth(admin)));
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    const second = await request(h.app).post(`${base()}/assets/refresh`).set(auth(owner));
    expect(second.body).toEqual(first.body);
    expect((await assets()).syncing).toBe(true);
    await h.deliverEmails();
    expect((await assets()).syncing).toBe(false);
  });
});

describe('DELETE …/connections/meta', () => {
  it('needs Owner + recent sign-in; 404 elsewhere', async () => {
    expectError(await request(h.app).delete(base()).set(auth(admin)), 403, 'FORBIDDEN');
    expectError(
      await request(h.app).delete(base()).set(auth(owner, owner.staleToken)),
      403,
      'FORBIDDEN',
      'reauth_required',
    );
    expectError(
      await request(h.app).delete(base(otherBusinessId)).set(auth(owner)),
      404,
      'NOT_FOUND',
    );
  });

  it('deletes the token from the vault, clears assets and defaults, keeps the history', async () => {
    await connect();
    const secrets = await h.database
      .forBusiness(businessId)
      .connectedAccount.findFirst({ select: { secretId: true } });
    const res = keep(await request(h.app).delete(base()).set(auth(owner)));
    expect(res.status).toBe(200);
    const body = metaConnectionSchema.parse(res.body);
    expect(body).toMatchObject({ status: 'disconnected', disconnectedBy: { type: 'user' } });
    // After a disconnect the dashboard step is back to not done.
    expect(await facebookStepDone()).toBe(false);
    expect((await assets()).assets).toEqual([]);
    const defaults = await request(h.app).get(`${base()}/defaults`).set(auth(viewer));
    expect(defaults.body).toEqual({ adAccountId: null, pageId: null });
    // The vault refuses to decrypt a revoked secret.
    await expect(runAsOwner(() => meta.vault.get(secrets?.secretId ?? ''))).rejects.toThrow();
    // A second disconnect returns the same disconnected connection.
    const again = await request(h.app).delete(base()).set(auth(owner));
    expect(metaConnectionSchema.parse(again.body).status).toBe('disconnected');
  });
});

describe("Meta's callbacks", () => {
  const signed = (issuedAt: number, userId = metaUserId) =>
    signRequestForTest(
      { algorithm: 'HMAC-SHA256', issued_at: issuedAt, user_id: userId },
      TEST_APP_SECRET,
    );
  const post = (path: string, value: string) =>
    request(h.app)
      .post(`/api/v1/connections/meta/${path}`)
      .type('form')
      .send({ signed_request: value });

  it('refuses a bad or missing signature (400)', async () => {
    const good = signed(1_766_400_000);
    const tampered = `${good.slice(0, -2)}AA`;
    expectError(await post('data-deletion', tampered), 400, 'VALIDATION_ERROR');
    expectError(
      await request(h.app).post('/api/v1/connections/meta/deauthorize').type('form').send({}),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('deauthorise: the token goes, the connection needs a reconnect (access_removed)', async () => {
    await connect();
    const res = await post('deauthorize', signed(1_766_400_100));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({});
    await h.deliverEmails();
    const now = await request(h.app).get(base()).set(auth(owner));
    expect(metaConnectionSchema.parse(now.body)).toMatchObject({
      status: 'needs_reconnect',
      reconnectReason: 'access_removed',
    });
  });

  it('data deletion: same request, same code; the business is disconnected; status completes', async () => {
    await connect();
    const value = signed(1_766_400_200);
    const first = await post('data-deletion', value);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const { url, confirmation_code: code } = first.body as {
      url: string;
      confirmation_code: string;
    };
    expect(code).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(url).toBe(`http://app.test/meta/data-deletion?code=${code}`);
    const second = await post('data-deletion', value);
    expect((second.body as { confirmation_code: string }).confirmation_code).toBe(code);

    const status = async () => {
      const res = await request(h.app).get(`/api/v1/connections/meta/data-deletion/${code}`);
      expect(res.status).toBe(200);
      return metaDataDeletionStatusSchema.parse(res.body);
    };
    expect((await status()).status).toBe('in_progress');
    await h.deliverEmails();
    expect(await status()).toMatchObject({
      status: 'completed',
      supportEmail: 'support@example.com',
    });
    const now = await request(h.app).get(base()).set(auth(owner));
    expect(metaConnectionSchema.parse(now.body)).toMatchObject({
      status: 'disconnected',
      disconnectedBy: { type: 'system' },
    });
  });

  it.each([
    ['deauthorize', 1_766_400_300],
    ['data-deletion', 1_766_400_400],
  ])(
    '%s: not stored is a 5xx with nothing left behind, and Meta’s next try works',
    async (path, at) => {
      await connect();
      await h.deliverEmails();
      const jobs = () =>
        h.database.forBusiness(businessId).outboxEvent.count({
          where: { jobName: 'meta.data_deletion', sentAt: null },
        });
      expect(await jobs()).toBe(0);
      const store = h.accounts.metaCallbacks?.store;
      if (store === undefined) throw new Error('no callback store');
      const real = store.recordRequest.bind(store);
      // The database refuses the job (its ID is too long), after the request itself was written.
      const broken = vi.spyOn(store, 'recordRequest').mockImplementation((input) =>
        real({
          ...input,
          jobFor: (id, connection) => ({
            ...input.jobFor(id, connection),
            jobId: 'x'.repeat(201),
          }),
        }),
      );
      try {
        for (let i = 0; i < 2; i += 1) {
          expect((await post(path, signed(at))).status).toBeGreaterThanOrEqual(500);
        }
      } finally {
        broken.mockRestore();
      }
      expect(await jobs()).toBe(0);
      expect((await post(path, signed(at))).status).toBe(200);
      expect(await jobs()).toBe(1);
      // Once more: answered, and not queued twice.
      expect((await post(path, signed(at))).status).toBe(200);
      expect(await jobs()).toBe(1);
      await h.deliverEmails();
      const now = metaConnectionSchema.parse(
        (await request(h.app).get(base()).set(auth(owner))).body,
      );
      expect(now.status).toBe(path === 'deauthorize' ? 'needs_reconnect' : 'disconnected');
    },
  );

  it('an unknown or malformed code is 404', async () => {
    expectError(
      await request(h.app).get(`/api/v1/connections/meta/data-deletion/${'A'.repeat(22)}`),
      404,
      'NOT_FOUND',
    );
    expectError(
      await request(h.app).get('/api/v1/connections/meta/data-deletion/bad'),
      404,
      'NOT_FOUND',
    );
  });
});

describe('the token never leaves the server', () => {
  it('is in no response, log line, Sentry report or email', () => {
    const everything = [
      ...bodies,
      ...h.logs,
      ...h.reported.map((r) => `${String(r.error)} ${JSON.stringify(r.context)}`),
      ...h.emails.map((m) => JSON.stringify(m)),
    ];
    expect(everything.length).toBeGreaterThan(10);
    for (const text of everything) {
      expect(text).not.toContain(TEST_TOKEN);
      expect(text).not.toContain(TEST_APP_SECRET);
    }
  });
});

/** Vault reads need a business context; the test reads as the system in this business. */
async function runAsOwner<T>(fn: () => Promise<T>): Promise<T> {
  const { asSystemIn } = await import('@marketing-os/gateway');
  return asSystemIn(h.database, businessId, 'test-vault-read', fn);
}
