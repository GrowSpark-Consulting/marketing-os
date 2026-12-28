/**
 * What the campaign wizard's test files share (days 17 and 18): a business connected to Facebook on
 * recorded Meta responses (never live calls), its ad account chosen, and short helpers for drafts.
 */
import { randomInt, randomUUID } from 'node:crypto';
import {
  campaignDraftSchema,
  connectedAssetsSchema,
  metaConnectionSchema,
  startMetaConnectionResponseSchema,
  type ActivityList,
  type CampaignDraft,
} from '@marketing-os/contracts';
import { fixture, testMp4, type Recorded } from '@marketing-os/connector-meta/testing';
import { monthlySpendLimitSetting } from '@marketing-os/gateway';
import { createUnavailableStorage } from '@marketing-os/storage';
import request from 'supertest';
import { expect } from 'vitest';
import {
  createHarness,
  type Harness,
  type HarnessOptions,
  type TestUser,
} from './accounts-harness.js';

export const noLimits = { hit: () => Promise.resolve({ count: 1, resetMs: 60_000 }) };

export const ACCOUNT = '1001001001';
export const down: Recorded = fixture('error-server');
export type Routes = Record<string, Recorded | Recorded[]>;

/** Meta's answers for the wizard. */
export const TARGETING: Routes = {
  'search?type=adgeolocation': fixture('targeting-locations'),
  'search?type=adgeolocationmeta': fixture('targeting-locations-meta'),
  'search?type=adinterest': fixture('targeting-interests'),
  'search?type=adinterestvalid': fixture('targeting-interests-valid'),
  [`act_${ACCOUNT}/saved_audiences`]: fixture('saved-audiences'),
  [`act_${ACCOUNT}/minimum_budgets`]: fixture('minimum-budgets'),
  [`act_${ACCOUNT}/reachestimate`]: fixture('reach-estimate'),
};
export const META_DOWN: Routes = Object.fromEntries(
  Object.keys(TARGETING).map((path) => [path, down]),
);

export interface Business {
  id: string;
  owner: TestUser;
  editor: TestUser;
  viewer: TestUser;
  call(
    method: 'get' | 'post' | 'patch' | 'put' | 'delete',
    path: string,
    body?: unknown,
    as?: TestUser,
  ): request.Test;
}

export const codes = (step: { issues: { path: string; code: string }[] }) =>
  step.issues.map((i) => `${i.path}:${i.code}`);
export const warningCodes = (step: { warnings: { code: string }[] }) =>
  step.warnings.map((w) => w.code);
export const refusedCodes = (res: { body: unknown }) =>
  (
    res.body as { error: { details: { issues: { path: string; code: string }[] } } }
  ).error.details.issues.map((i) => `${i.path}:${i.code}`);

export const CAMPAIGN = {
  name: 'Free dental check-up',
  goal: 'leads',
  specialAdCategories: ['none'],
  budgetType: 'daily',
};
export const inr = (amountMinor: number) => ({ amountMinor, currency: 'INR' });
export const CHENNAI = { type: 'city', key: '1023191', radiusKm: 25 };

/** Fails when an answer names a storage key, a storage path or a bucket. */
export function expectNoStoragePath(text: string | undefined): void {
  expect(text ?? '').not.toMatch(
    /storage_?key|businesses\/[0-9a-f-]{36}\/|\/original\.|files-private/i,
  );
}

export function createCampaignHarness(options: HarnessOptions = {}) {
  /** The media storage: what the worker would read, by key. */
  const files = new Map<string, Uint8Array>();
  const fileAt = (key: string) => {
    const file = files.get(key);
    return file === undefined ? Promise.reject(new Error(`no file ${key}`)) : Promise.resolve(file);
  };
  const h = createHarness({
    meta: true,
    capture: true,
    rateLimits: noLimits,
    storage: {
      ...createUnavailableStorage(),
      read: (key) => fileAt(key),
      readRange: async (key, start, length) => (await fileAt(key)).subarray(start, start + length),
    },
    ...options,
  });
  if (h.meta === undefined) throw new Error('meta harness missing');
  const meta = h.meta;
  let count = 0;

  async function newBusiness(on: Harness = h): Promise<Business> {
    count += 1;
    const n = String(count);
    const [owner, editor, viewer] = ['owner', 'editor', 'viewer'].map((role) =>
      on.user(`draft-${role}-${n}`),
    );
    if (!owner || !editor || !viewer) throw new Error('users');
    const id = (await on.createBusiness(owner, `Draft Co ${n}`)).id;
    await on.addMember(id, owner, editor, 'editor');
    await on.addMember(id, owner, viewer, 'viewer');
    return {
      id,
      owner,
      editor,
      viewer,
      call: (method, path, body, as = editor) => {
        const req = request(on.app)
          [method](`/api/v1/businesses/${id}${path}`)
          .set('Authorization', `Bearer ${as.token}`);
        // Where a file is stored is ours alone: checked on every answer the campaign tests get.
        void req.expect((res) => {
          expectNoStoragePath(res.text);
        });
        return body === undefined ? req : req.send(body as object);
      },
    };
  }

  /** Connected to Facebook; `select`: the Owner chose the ad account. */
  async function connected(
    options: { select?: boolean; account?: Record<string, unknown> } = {},
  ): Promise<Business & { assetId: string; brokenAssetId: string }> {
    const b = await newBusiness();
    const active = fixture('ad-account-active');
    meta.setRoutes({
      'oauth/access_token': fixture('oauth-exchange'),
      'me/permissions': fixture('permissions-all'),
      me: {
        status: 200,
        body: {
          id: `8${String(randomInt(100_000_000_000, 999_999_999_999))}`,
          client_business_id: '9876543210',
        },
      },
      '9876543210': fixture('business'),
      debug_token: fixture('debug-token'),
      act_1001001001: { ...active, body: { ...(active.body as object), ...options.account } },
      act_1001001002: fixture('ad-account-disabled'),
      'act_1001001001/adspixels': fixture('adspixels-empty'),
      'act_1001001002/adspixels': fixture('adspixels-empty'),
      'act_1001001001/promote_pages': { status: 200, body: { data: [], paging: {} } },
      'act_1001001002/promote_pages': fixture('error-permission'),
      '2001001001': fixture('page'),
      '2001001001?fields=access_token': fixture('page-token'),
      '3001001001': fixture('ig-user'),
    });
    const started = await b.call('post', '/connections/meta/start', {}, b.owner);
    const url = new URL(startMetaConnectionResponseSchema.parse(started.body).url);
    const done = await b.call(
      'post',
      '/connections/meta/complete',
      { code: 'AQBrecordedCode', state: url.searchParams.get('state') },
      b.owner,
    );
    expect(metaConnectionSchema.parse(done.body).status, JSON.stringify(done.body)).toBe('active');
    await h.deliverEmails();
    const { assets } = connectedAssetsSchema.parse(
      (await b.call('get', '/connections/meta/assets')).body,
    );
    const idOf = (externalId: string) => {
      const asset = assets.find((a) => a.kind === 'ad_account' && a.externalId === externalId);
      if (asset === undefined) throw new Error(`ad account ${externalId} missing`);
      return asset.id;
    };
    const assetId = idOf(ACCOUNT);
    if (options.select !== false) {
      const selected = await b.call(
        'put',
        '/connections/meta/assets/selection',
        { assetIds: [assetId] },
        b.owner,
      );
      expect(selected.status, JSON.stringify(selected.body)).toBe(200);
    }
    meta.setRoutes(TARGETING);
    return { ...b, assetId, brokenAssetId: idOf('1001001002') };
  }

  async function newDraft(b: Business, body: object = {}): Promise<CampaignDraft> {
    const res = await b.call('post', '/campaign-drafts', body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return campaignDraftSchema.parse(res.body);
  }
  async function save(
    b: Business,
    draft: { id: string },
    step: 'campaign' | 'ad_set' | 'ad' | 'lead_collection',
    body: object,
  ): Promise<CampaignDraft> {
    const res = await b.call('patch', `/campaign-drafts/${draft.id}/steps/${step}`, body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return campaignDraftSchema.parse(res.body);
  }
  async function read(b: Business, draft: { id: string }): Promise<CampaignDraft> {
    const res = await b.call('get', `/campaign-drafts/${draft.id}`, undefined, b.viewer);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return campaignDraftSchema.parse(res.body);
  }
  async function setCap(b: Business, amountMinor: number, currency = 'INR'): Promise<void> {
    await h.database.forBusiness(b.id).businessSetting.create({
      data: {
        businessId: b.id,
        key: monthlySpendLimitSetting(ACCOUNT),
        value: { amountMinor, currency },
      },
    });
  }
  const activity = async (b: Business, action: string) =>
    ((await b.call('get', `/activity?action=${action}&limit=100`)).body as ActivityList).data;

  /** An image as the media library leaves it: ready, with its clean file in storage. */
  async function image(b: Business, more: object = {}, bytes = 'image bytes'): Promise<string> {
    const id = randomUUID();
    const storageKey = `businesses/${b.id}/media/${id}/original.jpg`;
    files.set(storageKey, Buffer.from(bytes));
    await h.database.forBusiness(b.id).mediaAsset.create({
      data: {
        id,
        businessId: b.id,
        kind: 'image',
        status: 'ready',
        fileName: 'clinic.jpg',
        contentType: 'image/jpeg',
        sizeBytes: 200_000,
        width: 1080,
        height: 1080,
        storageKey,
        ...more,
      },
    });
    return id;
  }

  /** Day 22: a video as the media library leaves it: its length and shape are not known there. */
  async function video(b: Business, more: object = {}, bytes = testMp4()): Promise<string> {
    const id = randomUUID();
    const storageKey = `businesses/${b.id}/media/${id}/original.mp4`;
    files.set(storageKey, bytes);
    await h.database.forBusiness(b.id).mediaAsset.create({
      data: {
        id,
        businessId: b.id,
        kind: 'video',
        status: 'ready',
        fileName: 'clinic.mp4',
        contentType: 'video/mp4',
        sizeBytes: bytes.byteLength,
        storageKey,
        ...more,
      },
    });
    return id;
  }

  /** A form of the business's connected Page, which it chooses too. */
  async function leadForm(b: Business, more: object = {}): Promise<string> {
    const db = h.database.forBusiness(b.id);
    const page = await db.connectedAsset.findFirst({
      where: { kind: 'page', externalId: '2001001001' },
    });
    if (page === null) throw new Error('page missing');
    await db.connectedAsset.update({ where: { id: page.id }, data: { selected: true } });
    const form = await db.leadForm.create({
      data: {
        businessId: b.id,
        metaFormId: String(Date.now()) + String(randomInt(1000)),
        pageExternalId: page.externalId,
        name: 'Check-up form',
        origin: 'marketing_os',
        privacyPolicy: { url: 'https://sunrise.example.com/privacy', linkText: 'Privacy' },
        createdByType: 'user',
        ...more,
      },
    });
    return form.id;
  }

  return {
    h,
    meta,
    newBusiness,
    connected,
    newDraft,
    save,
    read,
    setCap,
    activity,
    image,
    video,
    leadForm,
  };
}
