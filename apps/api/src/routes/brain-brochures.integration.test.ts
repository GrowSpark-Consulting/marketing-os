/**
 * Brochures (Week 2 plan day 9; contracts shared/brain-sources.ts; D20): create → signed upload →
 * complete → (worker) → found items → confirm, and delete. Real PostgreSQL, Redis and object storage
 * (MinIO). The worker side (reading the file, the AI) is tested in apps/worker
 * (jobs/brain/brochure-pipeline.integration.test.ts); here the found items are written directly.
 */
import { randomUUID } from 'node:crypto';
import type {
  Brochure,
  ConfirmFoundItemsResult,
  CreateBrochureResponse,
  FoundItems,
} from '@marketing-os/contracts';
import { getContext, runWithContext } from '@marketing-os/core';
import type { StorageKey } from '@marketing-os/storage';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('owner');
const editor = h.user('editor');
const viewer = h.user('viewer');
const stranger = h.user('stranger');
let businessId: string;
let otherBusinessId: string;

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Brochures')).id;
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  otherBusinessId = (await h.createBusiness(stranger, 'Other business')).id;
});

afterAll(() => h.close());

const PDF = new TextEncoder().encode('%PDF-1.4\nSunrise Dental brochure\n%%EOF\n');
const pdfBody = (fileName = 'Sunrise Brochure 2026.pdf', sizeBytes = PDF.length) => ({
  fileName,
  contentType: 'application/pdf',
  sizeBytes,
});

const base = (business = businessId) => `/api/v1/businesses/${business}/brain/brochures`;
const auth = (user: TestUser) => ['Authorization', `Bearer ${user.token}`] as const;

const create = (user: TestUser, body: unknown = pdfBody(), business = businessId) =>
  request(h.app)
    .post(base(business))
    .set(...auth(user))
    .send(body as object);
const post = (user: TestUser, path: string, body: unknown = {}, business = businessId) =>
  request(h.app)
    .post(`${base(business)}${path}`)
    .set(...auth(user))
    .send(body as object);
const get = (user: TestUser, path: string, business = businessId) =>
  request(h.app)
    .get(`${base(business)}${path}`)
    .set(...auth(user));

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

async function createUploaded(user: TestUser = editor): Promise<CreateBrochureResponse> {
  const res = await create(user);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const created = res.body as CreateBrochureResponse;
  const put = await fetch(created.upload.url, {
    method: created.upload.method,
    headers: created.upload.headers,
    body: PDF,
  });
  expect(put.status).toBe(200);
  return created;
}

/** Makes the brochure `ready` with these found items (what brain.draft writes). */
async function makeReady(
  brochureId: string,
  items: {
    groupId: string;
    targetType: string;
    targetKey: string;
    label: string;
    value: unknown;
    confidence: 'high' | 'low';
  }[],
) {
  await inBusiness(async () => {
    const db = getContext().db;
    await db.brainBrochure.update({
      where: { id: brochureId },
      data: { status: 'ready', finishedAt: new Date(), jobId: null },
    });
    await db.brainFoundItem.createMany({
      data: items.map((item, position) => ({
        businessId,
        brochureId,
        ...item,
        value: item.value as string,
        position,
      })),
    });
  });
}

describe('POST …/brain/brochures', () => {
  it('starts an upload for an Editor: 201 { brochure, upload }, clean-up scheduled, no key or file name leaked', async () => {
    const res = await create(editor);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { brochure, upload } = res.body as CreateBrochureResponse;
    expect(brochure).toEqual({
      id: expect.any(String) as string,
      fileName: 'Sunrise Brochure 2026.pdf',
      contentType: 'application/pdf',
      sizeBytes: PDF.length,
      status: 'uploading',
      failureReason: null,
      jobId: null,
      foundCount: 0,
      confirmedAt: null,
      createdAt: expect.any(String) as string,
      finishedAt: null,
    });
    expect(upload).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'application/pdf' } });
    // The object is named by the server: the user's file name is never part of it.
    expect(upload.url).toContain(`/brochures/${brochure.id}/original.pdf`);
    expect(upload.url).not.toMatch(/Sunrise|Brochure%202026/);
    expect(JSON.stringify(res.body)).not.toContain('storageKey');

    const { task, outbox, activity } = await inBusiness(async () => {
      const db = getContext().db;
      return {
        task: await db.scheduledTask.findFirst({ where: { kind: 'brain.brochure_cleanup' } }),
        outbox: await db.outboxEvent.findFirst({ where: { jobName: 'brain.brochure_cleanup' } }),
        activity: await db.activityLog.findFirst({
          where: { action: 'brain.brochure_added', entityId: brochure.id },
        }),
      };
    });
    expect(task).toMatchObject({ module: 'brain', queueJobId: outbox?.jobId });
    expect(task?.payload).toEqual({
      businessId,
      correlationId: expect.any(String) as string,
      userId: expect.any(String) as string,
      brochureId: brochure.id,
      // Day 15: every job queued for a task names it (the registry's source of truth).
      scheduledTaskId: task?.id,
    });
    const delay = (task?.runAt.getTime() ?? 0) - new Date(brochure.createdAt).getTime();
    expect(delay).toBeGreaterThan(59 * 60_000);
    expect(delay).toBeLessThan(61 * 60_000);
    // Never the file name in the activity log.
    expect(activity?.metadata).toEqual({ contentType: 'application/pdf', sizeBytes: PDF.length });
  });

  it.each([
    [
      'a type not accepted',
      { ...pdfBody(), contentType: 'image/png' },
      'contentType',
      'file_type_not_allowed',
    ],
    ['an extension that does not match', pdfBody('brochure.exe'), 'fileName', 'extension_mismatch'],
    ['a file over 10 MB', pdfBody('b.pdf', 10 * 1024 * 1024 + 1), 'sizeBytes', 'file_too_large'],
  ])('refuses %s (400)', async (_name, body, path, code) => {
    const res = await create(editor, body);
    expectError(res, 400, 'VALIDATION_ERROR');
    expect(JSON.stringify(res.body)).toContain(path);
    expect(JSON.stringify(res.body)).toContain(code);
  });

  it('is refused for a Viewer (403) and for another business (404)', async () => {
    expectError(await create(viewer), 403, 'FORBIDDEN');
    expectError(await create(owner, pdfBody(), otherBusinessId), 404, 'NOT_FOUND');
  });
});

describe('POST …/brain/brochures/{id}/complete', () => {
  it('queues reading the uploaded file (202 extracting, jobId), then refuses a second complete', async () => {
    const { brochure } = await createUploaded();
    const res = await post(editor, `/${brochure.id}/complete`);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const done = res.body as Brochure;
    expect(done).toMatchObject({ id: brochure.id, status: 'extracting', failureReason: null });
    expect(done.jobId).toBe(`brain-brochure-${brochure.id}`);
    const outbox = await inBusiness(() =>
      getContext().db.outboxEvent.findFirst({ where: { jobId: done.jobId ?? '' } }),
    );
    expect(outbox).toMatchObject({ queue: 'default', jobName: 'brain.brochure_extract' });
    expect(outbox?.payload).toMatchObject({ businessId, brochureId: brochure.id });

    const again = await post(editor, `/${brochure.id}/complete`);
    expectError(again, 409, 'CONFLICT');
    expect(again.body).toMatchObject({ error: { details: { reason: 'invalid_state' } } });
  });

  it('fails as upload_missing when the file was never uploaded', async () => {
    const created = (await create(editor)).body as CreateBrochureResponse;
    const res = await post(editor, `/${created.brochure.id}/complete`);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      status: 'failed',
      failureReason: 'upload_missing',
      jobId: null,
    });
  });

  it('is refused for a Viewer (403) and for an unknown brochure (404)', async () => {
    const created = (await create(editor)).body as CreateBrochureResponse;
    expectError(await post(viewer, `/${created.brochure.id}/complete`), 403, 'FORBIDDEN');
    expectError(await post(editor, `/${randomUUID()}/complete`), 404, 'NOT_FOUND');
    expectError(await post(editor, '/not-a-uuid/complete'), 404, 'NOT_FOUND');
  });
});

describe('found items and confirm', () => {
  const items = [
    {
      groupId: 'business',
      targetType: 'field',
      targetKey: 'profile.businessName',
      label: 'Business name',
      value: 'Sunrise Dental',
      confidence: 'high' as const,
    },
    {
      groupId: 'contact',
      targetType: 'field',
      targetKey: 'contact.email',
      label: 'Email',
      value: 'new@sunrise.example',
      confidence: 'high' as const,
    },
    {
      groupId: 'business',
      targetType: 'field',
      targetKey: 'profile.tagline',
      label: 'Tagline',
      value: 'Smiles for all',
      confidence: 'low' as const,
    },
    {
      groupId: 'offerings',
      targetType: 'item',
      targetKey: 'service',
      label: 'Service',
      value: { name: 'Cleaning', priceNote: 'from' },
      confidence: 'high' as const,
    },
  ];

  it('shows nothing before ready, and confirm before ready is 409 invalid_state', async () => {
    const created = (await create(editor)).body as CreateBrochureResponse;
    const card = await get(viewer, `/${created.brochure.id}/found-items`);
    expect(card.status).toBe(200);
    expect(card.body).toEqual({ groups: [], confirmedAt: null, confirmedBy: null });
    const res = await post(editor, `/${created.brochure.id}/confirm`, { items: [] });
    expectError(res, 409, 'CONFLICT');
    expect(res.body).toMatchObject({ error: { details: { reason: 'invalid_state' } } });
  });

  it('groups the card, ticks high-confidence items for empty fields, and confirms the ticked items', async () => {
    // The email already has an accepted value: shown beside the found one, not ticked.
    const patch = await request(h.app)
      .patch(`/api/v1/businesses/${businessId}/brain`)
      .set(...auth(owner))
      .send({ fields: { 'contact.email': 'old@sunrise.example' } });
    expect(patch.status, JSON.stringify(patch.body)).toBe(200);

    const { brochure } = await createUploaded();
    await makeReady(brochure.id, items);
    const read = await get(viewer, `/${brochure.id}`);
    expect(read.body).toMatchObject({ status: 'ready', foundCount: 4, jobId: null });

    const card = (await get(viewer, `/${brochure.id}/found-items`)).body as FoundItems;
    expect(card.groups.map((group) => group.id)).toEqual(['business', 'offerings', 'contact']);
    const all = card.groups.flatMap((group) => group.items);
    const byLabel = Object.fromEntries(all.map((item) => [item.label, item]));
    expect(byLabel['Business name']).toMatchObject({
      target: { type: 'field', key: 'profile.businessName' },
      selected: true,
      currentValue: null,
      source: { type: 'file', fileName: 'Sunrise Brochure 2026.pdf' },
    });
    expect(byLabel['Email']).toMatchObject({
      selected: false,
      currentValue: 'old@sunrise.example',
    });
    expect(byLabel['Tagline']).toMatchObject({ selected: false, confidence: 'low' });
    expect(byLabel['Service']).toMatchObject({
      target: { type: 'item', kind: 'service' },
      selected: true,
    });

    const res = await post(editor, `/${brochure.id}/confirm`, {
      items: [
        { id: byLabel['Business name']?.id, value: 'Sunrise Dental Clinic' },
        { id: byLabel['Service']?.id },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const result = res.body as ConfirmFoundItemsResult;
    expect(result).toMatchObject({ savedFields: 1, savedItems: 1 });
    expect(result.brain.fields['profile.businessName']).toMatchObject({
      value: 'Sunrise Dental Clinic',
      source: 'ai',
    });
    // Unticked items are dropped: the email keeps its accepted value.
    expect(result.brain.fields['contact.email'].value).toBe('old@sunrise.example');
    expect(result.brain.fields['profile.tagline'].value).toBeNull();

    const services = await request(h.app)
      .get(`/api/v1/businesses/${businessId}/brain/services`)
      .set(...auth(viewer));
    expect((services.body as { data: unknown[] }).data).toEqual([
      expect.objectContaining({ name: 'Cleaning', status: 'accepted', source: 'ai' }),
    ]);

    const after = (await get(viewer, `/${brochure.id}/found-items`)).body as FoundItems;
    expect(after.confirmedAt).toEqual(expect.any(String));
    expect(after.confirmedBy).toMatchObject({ type: 'user', name: 'User editor' });
    expect(
      after.groups.flatMap((group) => group.items).find((i) => i.label === 'Business name'),
    ).toMatchObject({
      currentValue: 'Sunrise Dental Clinic',
      selected: false,
    });

    const { activity, changed } = await inBusiness(async () => {
      const db = getContext().db;
      return {
        activity: await db.activityLog.findFirst({
          where: { action: 'brain.found_items_confirmed', entityId: brochure.id },
        }),
        changed: await db.outboxEvent.count({ where: { jobName: 'brain.changed' } }),
      };
    });
    expect(activity?.metadata).toEqual({ savedFields: 1, savedItems: 1 });
    expect(changed).toBeGreaterThan(0);

    const again = await post(editor, `/${brochure.id}/confirm`, { items: [] });
    expectError(again, 409, 'CONFLICT');
    expect(again.body).toMatchObject({ error: { details: { reason: 'already_confirmed' } } });
  });

  it('refuses unknown IDs, repeated IDs and values that do not fit (400), saving nothing', async () => {
    const { brochure } = await createUploaded();
    await makeReady(brochure.id, items);
    const card = (await get(editor, `/${brochure.id}/found-items`)).body as FoundItems;
    const service = card.groups.flatMap((g) => g.items).find((i) => i.label === 'Service');
    const id = service?.id ?? '';

    const unknown = await post(editor, `/${brochure.id}/confirm`, {
      items: [{ id: randomUUID() }],
    });
    expectError(unknown, 400, 'VALIDATION_ERROR');
    expect(JSON.stringify(unknown.body)).toContain('items.0.id');

    const repeated = await post(editor, `/${brochure.id}/confirm`, { items: [{ id }, { id }] });
    expectError(repeated, 400, 'VALIDATION_ERROR');

    const badValue = await post(editor, `/${brochure.id}/confirm`, {
      items: [{ id, value: { name: '' } }],
    });
    expectError(badValue, 400, 'VALIDATION_ERROR');
    expect(JSON.stringify(badValue.body)).toContain('items.0.value.name');

    const read = await get(editor, `/${brochure.id}`);
    expect((read.body as Brochure).confirmedAt).toBeNull();
  });

  it('is refused for a Viewer (403) and for another business (404)', async () => {
    const { brochure } = await createUploaded();
    await makeReady(brochure.id, items);
    expectError(await post(viewer, `/${brochure.id}/confirm`, { items: [] }), 403, 'FORBIDDEN');
    expectError(
      await get(stranger, `/${brochure.id}/found-items`, otherBusinessId),
      404,
      'NOT_FOUND',
    );
    expectError(
      await post(stranger, `/${brochure.id}/confirm`, { items: [] }, otherBusinessId),
      404,
      'NOT_FOUND',
    );
  });
});

describe('GET and DELETE …/brain/brochures/{id}', () => {
  it('lets any member read it; another business gets 404', async () => {
    const { brochure } = await createUploaded();
    const res = await get(viewer, `/${brochure.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: brochure.id, status: 'uploading' });
    expectError(await get(stranger, `/${brochure.id}`, otherBusinessId), 404, 'NOT_FOUND');
  });

  it('deletes the row and the file (204); a Viewer cannot (403)', async () => {
    const { brochure } = await createUploaded();
    expectError(
      await request(h.app)
        .delete(`${base()}/${brochure.id}`)
        .set(...auth(viewer)),
      403,
      'FORBIDDEN',
    );
    const key = await inBusiness(async () => {
      const row = await getContext().db.brainBrochure.findFirst({ where: { id: brochure.id } });
      return row?.storageKey as StorageKey;
    });
    expect(await inBusiness(() => h.storage.head(key))).not.toBeNull();

    const res = await request(h.app)
      .delete(`${base()}/${brochure.id}`)
      .set(...auth(editor));
    expect(res.status).toBe(204);
    expect(await inBusiness(() => h.storage.head(key))).toBeNull();
    expectError(await get(editor, `/${brochure.id}`), 404, 'NOT_FOUND');
    const activity = await inBusiness(() =>
      getContext().db.activityLog.findFirst({
        where: { action: 'brain.brochure_deleted', entityId: brochure.id },
      }),
    );
    expect(activity?.metadata).toEqual({ status: 'uploading' });
  });
});
