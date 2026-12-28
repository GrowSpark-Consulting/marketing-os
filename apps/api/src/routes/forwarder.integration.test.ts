/**
 * The forwarder of the shared Meta app (Week 4 plan day 22; D23 "Forwarder"): the hub and a spoke, each as the
 * real app on the real database (one database here, which two deployments never share). Meta's calls are signed
 * as Meta signs them; nothing leaves this computer.
 */
import { createSecretKey, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { connectedAssetSchema, connectedAssetsSchema } from '@marketing-os/contracts';
import { signRequestForTest, signWebhookForTest } from '@marketing-os/connector-meta';
import { fixture, TEST_APP_SECRET } from '@marketing-os/connector-meta/testing';
import {
  checkForwarderCall,
  createLogger,
  noopErrorReporter,
  signForwarderCall,
} from '@marketing-os/core';
import { createMetaForwarderStore } from '@marketing-os/db/meta-forwarder';
import {
  createForwarderHub,
  createForwarderPageSync,
  createForwarderRelay,
  forwardedEventSchema,
  LEAD_GIVE_UP_MS,
  nextAttemptMs,
  type ForwardedEvent,
  type ForwarderFetch,
} from '@marketing-os/gateway';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHarness, expectError, type Harness } from '../test/accounts-harness.js';
import { createCampaignHarness } from '../test/campaign-harness.js';

vi.setConfig({ testTimeout: 60_000 });
const run = randomUUID().slice(0, 6);
const ACME = `acme-${run}`;
const ZEN = `zen-${run}`;
const keys = new Map([ACME, ZEN].map((name) => [name, createSecretKey(randomBytes(32))]));
const keyOf = (name: string) => {
  const key = keys.get(name);
  if (key === undefined) throw new Error(`no key of ${name}`);
  return key;
};
const newId = () => `27${String(randomInt(10_000_000_000, 99_999_999_999))}`;
const PAGE = '2001001001';

const hub = createCampaignHarness({ forwarder: { mode: 'hub', keys } });
/** What the spoke's hub says; changed by the tests. */
const asked: string[] = [];
const answers = { claim: 'claimed' as 'claimed' | 'taken' | 'down' };
const spoke = createCampaignHarness({
  forwarder: {
    mode: 'spoke',
    keys: new Map([[ACME, keyOf(ACME)]]),
    hub: createForwarderHub({
      hubUrl: 'http://hub.test',
      name: ACME,
      key: keyOf(ACME),
      fetch: (url, init) => {
        asked.push(
          `${new URL(url).pathname.replace('/api/v1/forwarder', '')} ${Buffer.from(init.body as Uint8Array).toString()}`,
        );
        const status = answers.claim === 'down' ? 503 : answers.claim === 'taken' ? 409 : 200;
        return Promise.resolve(
          new Response('{}', { status: url.endsWith('/claim') ? status : 200 }),
        );
      },
    }),
  },
});
const off = createHarness({ meta: true });
const store = createMetaForwarderStore(hub.h.database);
const logger = createLogger({ level: 'silent' });
afterAll(async () => {
  await Promise.all([hub.h.close(), spoke.h.close(), off.close()]);
});

// ---- Calls -----------------------------------------------------------------------------------------------

function signed(on: Harness, route: string, body: unknown, as = ACME, at = new Date()) {
  const text = JSON.stringify(body);
  const headers = signForwarderCall(keyOf(as), { spoke: as, route, body: Buffer.from(text) }, at);
  return { text, headers, send: () => post(on, route, text, headers) };
}
const post = (on: Harness, route: string, text: string, headers: Record<string, string> = {}) =>
  request(on.app)
    .post(`/api/v1/forwarder${route}`)
    .set({ 'Content-Type': 'application/json', ...headers })
    .send(text);
const claim = (pageId: string, as = ACME) => signed(hub.h, '/pages/claim', { pageId }, as).send();

const leadsWebhook = (leads: { pageId: string; leadId: string }[]) =>
  JSON.stringify({
    object: 'page',
    entry: leads.map(({ pageId, leadId }) => ({
      id: pageId,
      time: 1_766_900_000,
      changes: [
        {
          field: 'leadgen',
          value: {
            leadgen_id: leadId,
            page_id: pageId,
            form_id: '4001',
            created_time: 1_766_900_000,
          },
        },
      ],
    })),
  });
const fromMeta = (on: Harness, body: string, secret = TEST_APP_SECRET) =>
  request(on.app)
    .post('/api/v1/webhooks/meta')
    .set({
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': signWebhookForTest(body, secret),
    })
    .send(body);
const removal = (
  on: Harness,
  kind: 'deauthorize' | 'data-deletion',
  userId: string,
  issuedAt: number,
) =>
  request(on.app)
    .post(`/api/v1/connections/meta/${kind}`)
    .type('form')
    .send({
      signed_request: signRequestForTest(
        { algorithm: 'HMAC-SHA256', user_id: userId, issued_at: issuedAt },
        TEST_APP_SECRET,
      ),
    });

/** What the spokes got from the relay; every call must be signed for its spoke. */
type Got = { spoke: string; event: ForwardedEvent };
function relayTo(answer: (got: Got) => number | 'in_progress' | 'throw', now = () => new Date()) {
  const got: Got[] = [];
  const fetch: ForwarderFetch = (url, init) => {
    const name = new URL(url).hostname.replace('.test', '');
    const body = Buffer.from(init.body as Uint8Array);
    const headers = new Headers(init.headers);
    const call = { spoke: name, route: '/events', body };
    const check = checkForwarderCall(
      keyOf(name),
      call,
      (h) => headers.get(h) ?? undefined,
      new Date(),
    );
    expect(check.ok).toBe(true);
    const one = { spoke: name, event: forwardedEventSchema.parse(JSON.parse(body.toString())) };
    got.push(one);
    const result = answer(one);
    if (result === 'throw') return Promise.reject(new Error('connection refused'));
    const status = result === 'in_progress' ? 'in_progress' : 'done';
    return Promise.resolve(
      new Response(JSON.stringify({ status }), {
        status: typeof result === 'number' ? result : 200,
      }),
    );
  };
  const relay = createForwarderRelay({
    store,
    spokes: [ACME, ZEN].map((name) => ({ name, url: `http://${name}.test`, key: keyOf(name) })),
    logger,
    errorReporter: noopErrorReporter,
    fetch,
    now,
  });
  return { got, pass: () => relay.runOnce() };
}
const leadIdsOf = (got: Got[], name: string) =>
  got.flatMap(({ spoke: to, event }) =>
    to === name && event.type === 'lead' ? [event.lead.leadId] : [],
  );

// ---- Tests -----------------------------------------------------------------------------------------------

describe('who may call', () => {
  const pageId = newId();

  it('switched off, or on the other kind of deployment: there is no such route', async () => {
    for (const route of ['/events', '/pages/claim', '/pages/release', '/pages/sync']) {
      expectError(await signed(off, route, {}).send(), 404, 'NOT_FOUND');
    }
    expectError(await signed(hub.h, '/events', {}).send(), 404, 'NOT_FOUND');
    expectError(await signed(spoke.h, '/pages/claim', { pageId }).send(), 404, 'NOT_FOUND');
  });

  it('refuses a missing, wrong, moved, old or used signature, and changes nothing', async () => {
    const good = signed(hub.h, '/pages/claim', { pageId });
    const refused = async (
      text: string,
      headers: Record<string, string>,
      route = '/pages/claim',
    ) => {
      expectError(await post(hub.h, route, text, headers), 401, 'UNAUTHENTICATED');
    };
    await refused(good.text, {});
    await refused(JSON.stringify({ pageId: newId() }), good.headers);
    await refused(good.text, { ...good.headers, 'x-forwarder-spoke': ZEN });
    await refused(good.text, { ...good.headers, 'x-forwarder-spoke': 'nobody' });
    await refused(JSON.stringify({ pageIds: [] }), good.headers, '/pages/sync');
    const old = signed(hub.h, '/pages/claim', { pageId }, ACME, new Date(Date.now() - 6 * 60_000));
    await refused(old.text, old.headers);
    expect(await store.spokeOfPage(pageId)).toBeNull();

    expect((await good.send()).status).toBe(200);
    await refused(good.text, good.headers);
    // Two at once: one of them.
    const twice = signed(hub.h, '/pages/claim', { pageId });
    const both = await Promise.all([twice.send(), twice.send()]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 401]);
    // The same on a spoke.
    const event = {
      type: 'lead',
      lead: { leadId: '1', pageId, formId: null, adId: null, createdTime: null },
    };
    const sent = signed(spoke.h, '/events', event);
    expect((await sent.send()).status).toBe(200);
    expectError(await sent.send(), 401, 'UNAUTHENTICATED');
  });

  it('refuses a body it does not know', async () => {
    expectError(
      await signed(hub.h, '/pages/claim', { pageId: 'x' }).send(),
      400,
      'VALIDATION_ERROR',
    );
    const more = {
      type: 'lead',
      lead: { leadId: '1', pageId, formId: null, adId: null, createdTime: null, name: 'Asha' },
    };
    expectError(await signed(spoke.h, '/events', more).send(), 400, 'VALIDATION_ERROR');
  });

  it('signed calls do not use up the limit per address; others do', async () => {
    const small = createHarness({
      meta: true,
      forwarder: { mode: 'hub', keys },
      generalRateLimits: { perIpPerMinute: 3, perUserPerMinute: 100 },
    });
    for (let i = 0; i < 6; i += 1) {
      expect((await signed(small, '/pages/release', { pageIds: [] }).send()).status).toBe(200);
    }
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1)
      statuses.push((await post(small, '/pages/release', '{}')).status);
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
    await small.close();
  });
});

describe('one Page, one deployment', () => {
  it('the second deployment is refused until the first lets go', async () => {
    const pageId = newId();
    expect((await claim(pageId)).status).toBe(200);
    expect((await claim(pageId)).status).toBe(200);
    const refused = await claim(pageId, ZEN);
    expectError(refused, 409, 'CONFLICT');
    expect(refused.body).toMatchObject({
      error: { details: { reason: 'page_already_linked_elsewhere' } },
    });
    // Nobody lets go of another's Page.
    await signed(hub.h, '/pages/release', { pageIds: [pageId] }, ZEN).send();
    expect(await store.spokeOfPage(pageId)).toBe(ACME);
    await signed(hub.h, '/pages/release', { pageIds: [pageId] }).send();
    expect((await claim(pageId, ZEN)).status).toBe(200);
  });

  it('two at once: one of them', async () => {
    const pageId = newId();
    const both = await Promise.all([claim(pageId), claim(pageId, ZEN)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('the regular list mends what a call could not say, and names the conflicts', async () => {
    const [gone, kept, fresh, theirs, added] = [newId(), newId(), newId(), newId(), newId()];
    const early = new Date(Date.now() - 60 * 60_000);
    await store.claimPage(gone, ACME, early);
    await store.claimPage(kept, ACME, early);
    await store.claimPage(fresh, ACME, new Date());
    await store.claimPage(theirs, ZEN, early);
    const res = await signed(hub.h, '/pages/sync', { pageIds: [kept, theirs, added] }).send();
    expect(res.body).toEqual({ conflicts: [theirs] });
    const now = await Promise.all(
      [gone, kept, fresh, theirs, added].map((id) => store.spokeOfPage(id)),
    );
    // `fresh` was claimed while the list was on its way: it stays.
    expect(now).toEqual([null, ACME, ACME, ZEN, ACME]);
  });

  it('the Pages of a deployment that is off the list are free after the next start', async () => {
    const [left, kept] = [newId(), newId()];
    await store.claimPage(left, 'gone-client', new Date());
    await store.claimPage(kept, ZEN, new Date());
    expect((await claim(left)).status).toBe(409);
    await relayTo(() => 200).pass();
    expect((await claim(left)).status).toBe(200);
    expect(await store.spokeOfPage(kept)).toBe(ZEN);
  });

  it('a spoke tells the hub every Page it has', async () => {
    const told: string[][] = [];
    const sync = createForwarderPageSync({
      store: { subscribedPages: () => Promise.resolve(['1', '2']) },
      hub: {
        syncPages: (pageIds) => {
          told.push([...pageIds]);
          return told.length === 1
            ? Promise.reject(new Error('down'))
            : Promise.resolve({ conflicts: ['2'] });
        },
      },
      logger,
    });
    await sync.runOnce();
    await sync.runOnce();
    expect(told).toEqual([
      ['1', '2'],
      ['1', '2'],
    ]);
  });
});

describe('turning leads on', () => {
  const pageAssetOf = async (b: Awaited<ReturnType<typeof hub.connected>>) => {
    const { assets } = connectedAssetsSchema.parse(
      (await b.call('get', '/connections/meta/assets')).body,
    );
    const page = assets.find((a) => a.externalId === PAGE);
    if (page === undefined) throw new Error('page missing');
    await b.call('put', '/connections/meta/assets/selection', { assetIds: [page.id] }, b.owner);
    return page.id;
  };
  const metaTakes = {
    [`POST ${PAGE}/subscribed_apps`]: fixture('subscribed-apps-success'),
    [`DELETE ${PAGE}/subscribed_apps`]: fixture('subscribed-apps-success'),
  };
  const path = (id: string) => `/connections/meta/pages/${id}/lead-webhook`;

  it('on a spoke: asks the hub first, changes nothing when it says no or nothing, and lets go again', async () => {
    const b = await spoke.connected();
    const id = await pageAssetOf(b);
    spoke.meta.setRoutes(metaTakes);
    const status = async () => {
      const { assets } = connectedAssetsSchema.parse(
        (await b.call('get', '/connections/meta/assets')).body,
      );
      const page = assets.find((a) => a.id === id);
      return page?.kind === 'page' ? page.leadWebhookStatus : undefined;
    };
    const before = await status();
    asked.length = 0;
    answers.claim = 'taken';
    const refused = await b.call('post', path(id), {}, b.owner);
    expectError(refused, 409, 'CONFLICT');
    expect(refused.body).toMatchObject({
      error: { details: { reason: 'page_already_linked_elsewhere' } },
    });
    answers.claim = 'down';
    expectError(await b.call('post', path(id), {}, b.owner), 503, 'SERVICE_UNAVAILABLE');
    expect(await status()).toBe(before);
    expect(spoke.meta.requests()).toEqual([]);

    answers.claim = 'claimed';
    const on = await b.call('post', path(id), {}, b.owner);
    expect(connectedAssetSchema.parse(on.body)).toMatchObject({ leadWebhookStatus: 'subscribed' });
    expect((await b.call('delete', path(id), undefined, b.owner)).status).toBe(200);
    expect(asked).toEqual([
      ...Array<string>(3).fill(`/pages/claim {"pageId":"${PAGE}"}`),
      `/pages/release {"pageIds":["${PAGE}"]}`,
    ]);

    // Meta refuses: the Page is free for others again.
    asked.length = 0;
    spoke.meta.setRoutes({ [`POST ${PAGE}/subscribed_apps`]: fixture('error-permission') });
    await b.call('post', path(id), {}, b.owner);
    expect(asked.at(-1)).toBe(`/pages/release {"pageIds":["${PAGE}"]}`);
  });

  it('on the hub: a Page of another deployment cannot be linked, and the other way round', async () => {
    const b = await hub.connected();
    const id = await pageAssetOf(b);
    hub.meta.setRoutes(metaTakes);
    await store.releasePages([PAGE], ACME);
    expect((await claim(PAGE)).status).toBe(200);
    const refused = await b.call('post', path(id), {}, b.owner);
    expectError(refused, 409, 'CONFLICT');
    expect(refused.body).toMatchObject({
      error: { details: { reason: 'page_already_linked_elsewhere' } },
    });
    await signed(hub.h, '/pages/release', { pageIds: [PAGE] }).send();
    expect((await b.call('post', path(id), {}, b.owner)).status).toBe(200);
    expectError(await claim(PAGE), 409, 'CONFLICT');
    // Leads of the hub's own businesses stay in the process.
    const res = await fromMeta(hub.h, leadsWebhook([{ pageId: PAGE, leadId: newId() }]));
    expect(res.status).toBe(200);
    const jobs = await hub.h.database
      .forBusiness(b.id)
      .outboxEvent.count({ where: { jobName: 'meta.lead_process' } });
    expect(jobs).toBe(1);
    await b.call('delete', path(id), undefined, b.owner);
  });
});

describe('leads', () => {
  it('go only to the deployment that has the Page, once, with IDs only', async () => {
    const [acmePage, zenPage, nobody] = [newId(), newId(), newId()];
    await store.claimPage(acmePage, ACME, new Date());
    await store.claimPage(zenPage, ZEN, new Date());
    const [one, two, three, lost] = [newId(), newId(), newId(), newId()];
    const body = leadsWebhook([
      { pageId: acmePage, leadId: one },
      { pageId: zenPage, leadId: two },
      { pageId: acmePage, leadId: three },
      { pageId: nobody, leadId: lost },
    ]);
    const relay = relayTo(() => 200);
    // Not Meta's signature: nothing is kept, nothing goes on.
    expectError(await fromMeta(hub.h, body, 'another secret'), 401, 'UNAUTHENTICATED');
    await relay.pass();
    expect(relay.got).toEqual([]);

    expect((await fromMeta(hub.h, body)).status).toBe(200);
    // Meta repeats itself.
    expect((await fromMeta(hub.h, body)).status).toBe(200);
    await relay.pass();
    await relay.pass();
    expect(leadIdsOf(relay.got, ACME).sort()).toEqual([one, three].sort());
    expect(leadIdsOf(relay.got, ZEN)).toEqual([two]);
    expect(relay.got.find(({ spoke: name }) => name === ACME)?.event).toEqual({
      type: 'lead',
      lead: {
        leadId: one,
        pageId: acmePage,
        formId: '4001',
        adId: null,
        createdTime: 1_766_900_000,
      },
    });
  });

  it('a deployment that is down gets them later; the other one does not wait', async () => {
    const [acmePage, zenPage] = [newId(), newId()];
    await store.claimPage(acmePage, ACME, new Date());
    await store.claimPage(zenPage, ZEN, new Date());
    const [one, two, three] = [newId(), newId(), newId()];
    await fromMeta(
      hub.h,
      leadsWebhook([
        { pageId: acmePage, leadId: one },
        { pageId: acmePage, leadId: two },
        { pageId: zenPage, leadId: three },
      ]),
    );
    const clock = { now: new Date(Date.now() + 1000) };
    const state = { acme: 'throw' as 'throw' | number };
    const relay = relayTo(
      ({ spoke: name }) => (name === ACME ? state.acme : 200),
      () => clock.now,
    );
    await relay.pass();
    expect(leadIdsOf(relay.got, ZEN)).toEqual([three]);
    // After one failure the rest of its line is not tried.
    expect(leadIdsOf(relay.got, ACME)).toHaveLength(1);
    await relay.pass();
    expect(leadIdsOf(relay.got, ACME)).toHaveLength(1);
    state.acme = 503;
    clock.now = new Date(clock.now.getTime() + nextAttemptMs(0));
    await relay.pass();
    expect(leadIdsOf(relay.got, ACME)).toHaveLength(2);
    state.acme = 200;
    clock.now = new Date(clock.now.getTime() + nextAttemptMs(2));
    relay.got.length = 0;
    await relay.pass();
    expect(leadIdsOf(relay.got, ACME).sort()).toEqual([one, two].sort());
    expect([0, 1, 2, 30].map(nextAttemptMs)).toEqual([5000, 10_000, 20_000, 900_000]);
  });

  it('given up after two days, kept for inspection, and can be sent again', async () => {
    const pageId = newId();
    await store.claimPage(pageId, ACME, new Date());
    const leadId = newId();
    await fromMeta(hub.h, leadsWebhook([{ pageId, leadId }]));
    await relayTo(() => 500).pass();
    const late = () => new Date(Date.now() + LEAD_GIVE_UP_MS + 60_000);
    const relay = relayTo(() => 200, late);
    await relay.pass();
    expect(leadIdsOf(relay.got, ACME)).not.toContain(leadId);
    const [failed] = (await store.listFailed(100)).filter((f) => f.spoke === ACME);
    expect(failed).toMatchObject({ kind: 'lead', lastError: 'http_500' });
    expect(await store.retryFailed(new Date())).toBeGreaterThan(0);
    const again = relayTo(() => 200);
    await again.pass();
    expect(leadIdsOf(again.got, ACME)).toContain(leadId);
  });
});

describe('a person removes the app or asks for deletion', () => {
  it('every deployment hears of it, by a hash; one code; done when all are done', async () => {
    const userId = `9${newId()}`;
    const issuedAt = Math.floor(Date.now() / 1000);
    const first = await removal(hub.h, 'data-deletion', userId, issuedAt);
    expect(first.status).toBe(200);
    const { confirmation_code: code, url } = first.body as {
      confirmation_code: string;
      url: string;
    };
    expect(url).toContain(`/meta/data-deletion?code=${code}`);
    // The same request again: the same code, and nobody is told twice.
    expect((await removal(hub.h, 'data-deletion', userId, issuedAt)).body).toEqual(first.body);

    const state: { zen: 200 | 'in_progress' } = { zen: 'in_progress' };
    const clock = { now: new Date() };
    const relay = relayTo(
      ({ spoke: name }) => (name === ZEN ? state.zen : 200),
      () => clock.now,
    );
    const status = async () =>
      (await request(hub.h.app).get(`/api/v1/connections/meta/data-deletion/${code}`)).body as {
        status: string;
        completedAt: string | null;
      };
    expect((await status()).status).toBe('in_progress');
    await relay.pass();
    const removals = relay.got.filter(({ event }) => event.type === 'removal');
    expect(removals.map(({ spoke: name }) => name).sort()).toEqual([ACME, ZEN].sort());
    expect(JSON.stringify(removals)).not.toContain(userId);
    expect(await status()).toMatchObject({ status: 'in_progress', completedAt: null });
    state.zen = 200;
    clock.now = new Date(clock.now.getTime() + nextAttemptMs(0));
    await relay.pass();
    const done = await status();
    expect(done.status).toBe('completed');
    expect(done.completedAt).not.toBeNull();

    // An app removal goes to all of them too.
    relay.got.length = 0;
    expect((await removal(hub.h, 'deauthorize', userId, issuedAt)).body).toEqual({});
    clock.now = new Date();
    await relay.pass();
    expect(relay.got.map(({ event }) => event.type === 'removal' && event.removal.kind)).toEqual([
      'deauthorize',
      'deauthorize',
    ]);
  });

  it.each(['deauthorize', 'data-deletion'] as const)(
    '%s the hub cannot store: 5xx and nobody is told; Meta’s next try reaches everybody (day 23)',
    async (kind) => {
      const b = await hub.connected();
      const db = hub.h.database.forBusiness(b.id);
      const account = await db.connectedAccount.findFirst({ where: { provider: 'meta' } });
      const userId = account?.externalUserIds[0] ?? '';
      const issuedAt = Math.floor(Date.now() / 1000);
      const jobs = () => db.outboxEvent.count({ where: { jobName: 'meta.data_deletion' } });
      const callbacks = hub.h.accounts.metaCallbacks?.store;
      if (callbacks === undefined) throw new Error('no callback store');
      const real = callbacks.recordRequest.bind(callbacks);
      // The database refuses the job, after the request and its deliveries were written.
      const broken = vi.spyOn(callbacks, 'recordRequest').mockImplementation((input) =>
        real({
          ...input,
          jobFor: (id, connection) => ({
            ...input.jobFor(id, connection),
            jobId: 'x'.repeat(201),
          }),
        }),
      );
      try {
        const res = await removal(hub.h, kind, userId, issuedAt);
        expect(res.status).toBeGreaterThanOrEqual(500);
      } finally {
        broken.mockRestore();
      }
      const relay = relayTo(() => 200);
      await relay.pass();
      expect(relay.got).toEqual([]);
      expect(await jobs()).toBe(0);

      expect((await removal(hub.h, kind, userId, issuedAt)).status).toBe(200);
      expect(await jobs()).toBe(1);
      await relay.pass();
      expect(relay.got.map(({ spoke: name }) => name).sort()).toEqual([ACME, ZEN].sort());
    },
  );

  it('switched off: Meta’s request is done here alone, as before', async () => {
    const res = await removal(off, 'data-deletion', `9${newId()}`, 1_766_900_001);
    const { confirmation_code: code } = res.body as { confirmation_code: string };
    const status = await request(off.app).get(`/api/v1/connections/meta/data-deletion/${code}`);
    expect(status.body).toMatchObject({ status: 'completed' });
    // Nor does a lead of a Page that a hub gave to somebody go anywhere.
    const pageId = newId();
    await store.claimPage(pageId, ACME, new Date());
    await fromMeta(off, leadsWebhook([{ pageId, leadId: newId() }]));
    const relay = relayTo(() => 200);
    await relay.pass();
    expect(relay.got).toEqual([]);
  });
});

describe('a spoke', () => {
  let b: Awaited<ReturnType<typeof spoke.connected>>;
  const db = () => spoke.h.database.forBusiness(b.id);
  beforeAll(async () => {
    b = await spoke.connected();
  });

  it('takes a forwarded lead the way it takes Meta’s own, and a repeat once', async () => {
    const pageId = newId();
    await db().connectedAsset.updateMany({
      where: { kind: 'page', externalId: PAGE },
      data: { externalId: pageId, leadWebhookStatus: 'subscribed' },
    });
    expect(await store.subscribedPages()).toContain(pageId);
    const leadId = newId();
    const lead = { leadId, pageId, formId: '4001', adId: null, createdTime: 1_766_900_000 };
    // Over the wire, from the real relay.
    const server = spoke.h.app.listen(0);
    const { port } = server.address() as AddressInfo;
    await store.addLeads([{ spoke: ACME, lead }]);
    const relay = createForwarderRelay({
      store,
      spokes: [{ name: ACME, url: `http://127.0.0.1:${String(port)}`, key: keyOf(ACME) }],
      logger,
      errorReporter: noopErrorReporter,
    });
    await relay.runOnce();
    server.close();
    const jobs = () =>
      db().outboxEvent.findMany({
        where: { jobName: 'meta.lead_process' },
        select: { payload: true },
      });
    expect(await jobs()).toEqual([
      { payload: expect.objectContaining({ metaLeadId: leadId, pageId }) as unknown },
    ]);
    expect((await store.listFailed(100)).some((f) => f.spoke === ACME)).toBe(false);
    // From the hub again, and from Meta itself.
    const again = await signed(spoke.h, '/events', { type: 'lead', lead }).send();
    expect(again.body).toEqual({ status: 'done' });
    await fromMeta(spoke.h, leadsWebhook([{ pageId, leadId }]));
    expect(await jobs()).toHaveLength(1);
  });

  it('finds the connection by the hash, removes it, and says when it is done', async () => {
    const account = await db().connectedAccount.findFirst({ where: { provider: 'meta' } });
    const userId = account?.externalUserIds[0] ?? '';
    expect(userId).toMatch(/^\d+$/);
    // The hash as the hub's database keeps it.
    const { createHash } = await import('node:crypto');
    const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
    const event = {
      type: 'removal',
      removal: {
        kind: 'data_deletion',
        requestHash: sha256(`data_deletion:${userId}:1766900000`),
        userHash: sha256(userId),
      },
    };
    const send = async () => (await signed(spoke.h, '/events', event).send()).body as object;
    expect(await send()).toEqual({ status: 'in_progress' });
    expect(await send()).toEqual({ status: 'in_progress' });
    await spoke.h.deliverEmails();
    expect(await send()).toEqual({ status: 'done' });
    const after = await db().connectedAccount.findFirst({ where: { provider: 'meta' } });
    expect(after?.status).toBe('disconnected');
    // Nobody it knows: done at once.
    const stranger = { ...event.removal, requestHash: sha256(randomUUID()), userHash: sha256('1') };
    const res = await signed(spoke.h, '/events', { type: 'removal', removal: stranger }).send();
    expect(res.body).toEqual({ status: 'done' });
  });
});
