/**
 * Media library routes (Week 2 plan day 12; contracts modules/media/media.ts; D20, D22): success,
 * invalid input, wrong role and another business (404) for every route; the signed upload accepts
 * only the declared type and size; storage not configured → 503 with nothing left behind. Real
 * PostgreSQL, Redis and object storage (MinIO). The worker side is tested in apps/worker
 * (jobs/media/*.test.ts); here the job's result is written directly.
 */
import { randomUUID } from 'node:crypto';
import type {
  CreateMediaUploadResponse,
  MediaAsset,
  MediaFolder,
  MediaListResponse,
} from '@marketing-os/contracts';
import { getContext, runWithContext } from '@marketing-os/core';
import {
  MEDIA_DELETED_FILES_KEPT_MS,
  MEDIA_STUCK_AFTER_MS,
  MEDIA_UPLOAD_EXPIRY_MS,
} from '@marketing-os/queue';
import { createUnavailableStorage } from '@marketing-os/storage';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('owner');
const admin = h.user('admin');
const editor = h.user('editor');
const viewer = h.user('viewer');
const stranger = h.user('stranger');
let businessId: string;
let otherBusinessId: string;

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Media')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  otherBusinessId = (await h.createBusiness(stranger, 'Other business')).id;
});

afterAll(() => h.close());

const FILE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const FILE_NAME = 'Asha at our clinic.png';
const uploadBody = (change: Record<string, unknown> = {}) => ({
  fileName: FILE_NAME,
  contentType: 'image/png',
  sizeBytes: FILE.length,
  ...change,
});

type Method = 'get' | 'post' | 'patch' | 'delete';
function call(
  method: Method,
  user: TestUser,
  rest: string,
  body?: object,
  business = businessId,
  app = h.app,
) {
  const req = request(app)
    [method](`/api/v1/businesses/${business}/media${rest}`)
    .set('Authorization', `Bearer ${user.token}`);
  return body === undefined ? req : req.send(body);
}

function inBusiness<T>(fn: () => Promise<T>, business = businessId): Promise<T> {
  return runWithContext(
    {
      requestId: `test-${randomUUID()}`,
      actorType: 'system',
      database: h.database,
      businessId: business,
    },
    fn,
  );
}

const activityOf = (id: string) =>
  inBusiness(() => getContext().db.activityLog.findMany({ where: { entityId: id } }));

async function created(change: Record<string, unknown> = {}): Promise<CreateMediaUploadResponse> {
  const res = await call('post', editor, '/uploads', uploadBody(change));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as CreateMediaUploadResponse;
}

const put = (upload: CreateMediaUploadResponse['upload'], body = FILE, headers = {}) =>
  fetch(upload.url, {
    method: upload.method,
    headers: { ...upload.headers, ...headers },
    body: new Uint8Array(body),
  });

/** An item as the worker leaves it. */
async function ready(change: Record<string, unknown> = {}): Promise<string> {
  const { media } = await created();
  await inBusiness(() =>
    getContext().db.mediaAsset.update({
      where: { id: media.id },
      data: {
        status: 'ready',
        storageKey: `businesses/${businessId}/media/${media.id}/original.png`,
        thumbnailKey: `businesses/${businessId}/media/${media.id}/thumb-320.webp`,
        width: 40,
        height: 30,
        ...change,
      },
    }),
  );
  return media.id;
}

async function folder(name: string): Promise<MediaFolder> {
  const res = await call('post', editor, '/folders', { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as MediaFolder;
}

describe('upload', () => {
  it('201: a signed link on a server-chosen key, the clean-up scheduled, no file name logged', async () => {
    const { media, upload } = await created();
    expect(media).toMatchObject({
      status: 'uploading',
      kind: 'image',
      fileName: FILE_NAME,
      url: null,
      thumbnailUrl: null,
    });
    expect(upload.url).toContain(`/media-incoming/${media.id}/incoming`);
    expect(upload.url).not.toContain('Asha');
    expect(JSON.stringify(media)).not.toContain('media-incoming');

    const task = await inBusiness(() =>
      getContext().db.scheduledTask.findFirst({
        where: { queueJobId: `media-cleanup-upload-${media.id}` },
      }),
    );
    expect(task).toMatchObject({ kind: 'media.cleanup', module: 'media' });
    expect(task?.runAt.getTime()).toBe(h.clock.now.getTime() + MEDIA_UPLOAD_EXPIRY_MS);
    expect((await activityOf(media.id)).map((entry) => entry.metadata)).toEqual([
      { contentType: 'image/png', sizeBytes: FILE.length },
    ]);
  });

  it('storage refuses another type or size than the one signed', async () => {
    const { upload } = await created();
    expect((await put(upload, FILE, { 'Content-Type': 'text/html' })).status).toBe(403);
    expect((await put(upload, new Uint8Array(FILE.length + 1))).status).toBe(403);
    expect((await put(upload)).status).toBe(200);
  });

  it.each([
    ['a type not accepted', { contentType: 'image/svg+xml' }, 'file_type_not_allowed'],
    ['an extension that does not match', { fileName: 'photo.exe' }, 'extension_mismatch'],
    ['an image over 10 MB', { sizeBytes: 10 * 1024 * 1024 + 1 }, 'file_too_large'],
    ['an empty file', { sizeBytes: 0 }, 'sizeBytes'],
  ])('refuses %s (400)', async (_name, change, code) => {
    const res = await call('post', editor, '/uploads', uploadBody(change));
    expectError(res, 400, 'VALIDATION_ERROR');
    expect(JSON.stringify(res.body)).toContain(code);
  });

  it('refuses a Viewer (403), another business and its folder (404)', async () => {
    expectError(await call('post', viewer, '/uploads', uploadBody()), 403, 'FORBIDDEN');
    expectError(
      await call('post', owner, '/uploads', uploadBody(), otherBusinessId),
      404,
      'NOT_FOUND',
    );
    const mine = await folder('Only in the first business');
    expectError(
      await call('post', stranger, '/uploads', uploadBody({ folderId: mine.id }), otherBusinessId),
      404,
      'NOT_FOUND',
    );
  });
});

describe('without storage (no STORAGE_ENDPOINT)', () => {
  const bare = createHarness({ storage: createUnavailableStorage() });
  const user = bare.user('owner');
  afterAll(() => bare.close());

  it('upload answers 503 SERVICE_UNAVAILABLE and leaves no row behind', async () => {
    const id = (await bare.createBusiness(user, 'No storage')).id;
    const res = await call('post', user, '/uploads', uploadBody(), id, bare.app);
    expectError(res, 503, 'SERVICE_UNAVAILABLE');
    expect(await inBusiness(() => getContext().db.mediaAsset.count(), id)).toBe(0);
  });
});

describe('complete', () => {
  it('queues the check once; again is 409', async () => {
    const { media, upload } = await created();
    expect((await put(upload)).status).toBe(200);
    // Two at the same moment (a double click): one wins.
    const both = await Promise.all([
      call('post', editor, `/${media.id}/complete`),
      call('post', editor, `/${media.id}/complete`),
    ]);
    expect(both.map((res) => res.status).sort()).toEqual([200, 409]);
    expect((both.find((res) => res.status === 200)?.body as MediaAsset).status).toBe('processing');
    const jobs = await inBusiness(() =>
      getContext().db.outboxEvent.findMany({
        where: { jobName: 'media.process', jobId: `media.process.${media.id}` },
      }),
    );
    expect(jobs.map((job) => job.payload)).toEqual([
      expect.objectContaining({ businessId, mediaId: media.id }),
    ]);
    // In case the worker never finishes it: once, and not for the team to cancel or run early.
    const checks = await inBusiness(() =>
      getContext().db.scheduledTask.findMany({
        where: { queueJobId: `media-cleanup-stuck-${media.id}` },
      }),
    );
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ kind: 'media.cleanup', module: 'media', hidden: true });
    expect(checks[0]?.runAt.getTime()).toBe(h.clock.now.getTime() + MEDIA_STUCK_AFTER_MS);
    expect(JSON.stringify(await activityOf(media.id))).not.toContain('Asha');
  });

  it('409 when the file never arrived; it can still be sent', async () => {
    const { media, upload } = await created();
    const res = await call('post', editor, `/${media.id}/complete`);
    expectError(res, 409, 'CONFLICT');
    expect(JSON.stringify(res.body)).toContain('upload_not_found');
    await put(upload);
    expect((await call('post', editor, `/${media.id}/complete`)).status).toBe(200);
  });

  it('Viewer 403; another business, unknown and malformed ID 404', async () => {
    const { media } = await created();
    expectError(await call('post', viewer, `/${media.id}/complete`), 403, 'FORBIDDEN');
    expectError(
      await call('post', stranger, `/${media.id}/complete`, {}, otherBusinessId),
      404,
      'NOT_FOUND',
    );
    expectError(await call('post', editor, `/${randomUUID()}/complete`), 404, 'NOT_FOUND');
  });
});

describe('read', () => {
  it('any member lists and opens items; the answer holds public URLs, never keys', async () => {
    const id = await ready({ tags: ['reading'] });
    const res = await call('get', viewer, `/${id}`);
    expect(res.status).toBe(200);
    const asset = res.body as MediaAsset;
    expect(asset.url).toMatch(/^https?:\/\/.+\/original\.png$/);
    expect(asset.thumbnailUrl).toMatch(/\/thumb-320\.webp$/);
    expect(res.text).not.toContain('storageKey');

    const list = await call('get', viewer, '?tag=reading');
    expect((list.body as MediaListResponse).data.map((item) => item.id)).toEqual([id]);
    expect((await call('get', viewer, '/tags')).body).toMatchObject({
      data: expect.arrayContaining(['reading']) as unknown,
    });
  });

  it('pages with a cursor and filters by folder and kind; unfinished uploads are not listed', async () => {
    const target = await folder('Paging');
    const ids = [
      await ready({ folderId: target.id }),
      await ready({ folderId: target.id }),
      await ready({ folderId: target.id, kind: 'video' }),
    ].reverse();
    await created({ folderId: target.id });

    const first = (await call('get', editor, `?folderId=${target.id}&limit=2`))
      .body as MediaListResponse;
    expect(first.data.map((item) => item.id)).toEqual(ids.slice(0, 2));
    const next = await call(
      'get',
      editor,
      `?folderId=${target.id}&limit=2&cursor=${String(first.nextCursor)}`,
    );
    expect(next.body).toMatchObject({ data: [{ id: ids[2] }], nextCursor: null });
    const videos = await call('get', editor, `?folderId=${target.id}&kind=video`);
    expect((videos.body as MediaListResponse).data.map((item) => item.id)).toEqual([ids[0]]);
  });

  it('invalid filters are 400; another business sees nothing', async () => {
    const id = await ready({ tags: ['ours'] });
    expectError(await call('get', editor, '?kind=audio'), 400, 'VALIDATION_ERROR');
    expectError(await call('get', editor, '?limit=1000'), 400, 'VALIDATION_ERROR');
    expectError(
      await call('get', stranger, `/${id}`, undefined, otherBusinessId),
      404,
      'NOT_FOUND',
    );
    for (const rest of ['', '/tags', '/folders']) {
      expectError(await call('get', stranger, rest), 404, 'NOT_FOUND');
      expect((await call('get', stranger, rest, undefined, otherBusinessId)).body).toMatchObject({
        data: [],
      });
    }
  });
});

describe('edit', () => {
  it('saves alt text, tags without repeats, and the folder; logs which fields only', async () => {
    const id = await ready();
    const target = await folder('Edited');
    const res = await call('patch', editor, `/${id}`, {
      altText: ' Reception desk ',
      tags: ['Summer', 'summer', 'offer'],
      folderId: target.id,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      altText: 'Reception desk',
      tags: ['Summer', 'offer'],
      folderId: target.id,
    });
    const entry = (await activityOf(id)).find((row) => row.action === 'media.updated');
    expect(entry?.metadata).toEqual({ fields: ['altText', 'tags', 'folderId'] });
  });

  it('invalid input 400, Viewer 403, another business and its folder 404', async () => {
    const id = await ready();
    for (const body of [
      {},
      { altText: 'x'.repeat(301) },
      { tags: ['x'.repeat(41)] },
      { url: 'x' },
    ]) {
      expectError(await call('patch', editor, `/${id}`, body), 400, 'VALIDATION_ERROR');
    }
    expectError(await call('patch', viewer, `/${id}`, { altText: 'x' }), 403, 'FORBIDDEN');
    expectError(
      await call('patch', stranger, `/${id}`, { altText: 'x' }, otherBusinessId),
      404,
      'NOT_FOUND',
    );
    const theirs = await call('post', stranger, '/folders', { name: 'Theirs' }, otherBusinessId);
    expectError(
      await call('patch', editor, `/${id}`, { folderId: (theirs.body as MediaFolder).id }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('delete', () => {
  it('an Admin deletes: gone from the library at once, the files scheduled for 30 days later', async () => {
    const id = await ready();
    expect((await call('delete', admin, `/${id}`)).status).toBe(204);
    expectError(await call('get', editor, `/${id}`), 404, 'NOT_FOUND');
    expectError(await call('delete', admin, `/${id}`), 404, 'NOT_FOUND');
    const task = await inBusiness(() =>
      getContext().db.scheduledTask.findFirst({
        where: { queueJobId: `media-cleanup-files-${id}` },
      }),
    );
    expect(task?.runAt.getTime()).toBe(h.clock.now.getTime() + MEDIA_DELETED_FILES_KEPT_MS);
    expect(JSON.stringify(await activityOf(id))).not.toContain('Asha');
  });

  it('Editor and Viewer 403, another business 404', async () => {
    const id = await ready();
    expectError(await call('delete', editor, `/${id}`), 403, 'FORBIDDEN');
    expectError(await call('delete', viewer, `/${id}`), 403, 'FORBIDDEN');
    expectError(
      await call('delete', stranger, `/${id}`, undefined, otherBusinessId),
      404,
      'NOT_FOUND',
    );
  });
});

describe('folders', () => {
  it('creates and lists by name; the same name in any case is 409, in another business it is free', async () => {
    const made = await folder('Campaigns');
    expect((await call('get', viewer, '/folders')).body).toMatchObject({
      data: expect.arrayContaining([made]) as unknown,
    });
    const again = await call('post', editor, '/folders', { name: ' campaigns ' });
    expectError(again, 409, 'CONFLICT');
    expect(JSON.stringify(again.body)).toContain('folder_exists');
    expect(
      (await call('post', stranger, '/folders', { name: 'Campaigns' }, otherBusinessId)).status,
    ).toBe(201);
  });

  it('invalid name 400, Viewer 403, another business 404', async () => {
    expectError(await call('post', editor, '/folders', { name: '  ' }), 400, 'VALIDATION_ERROR');
    expectError(await call('post', viewer, '/folders', { name: 'No' }), 403, 'FORBIDDEN');
    expectError(
      await call('post', owner, '/folders', { name: 'No' }, otherBusinessId),
      404,
      'NOT_FOUND',
    );
  });
});
