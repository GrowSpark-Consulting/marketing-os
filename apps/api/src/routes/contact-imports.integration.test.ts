/**
 * Contact import and export routes (Week 2 plan day 12; contracts shared/contact-imports.ts; D19,
 * D24): success, invalid input, wrong role and another business (404) for every route; signed links
 * never reach another business's file; storage not configured → 503. Real PostgreSQL, Redis and
 * object storage (MinIO). The worker side is tested in apps/worker (jobs/contacts/*.test.ts); here the
 * job results are written directly.
 */
import { randomUUID } from 'node:crypto';
import type {
  ContactExport,
  ContactImport,
  createContactImportResponseSchema,
  SignedDownload,
} from '@marketing-os/contracts';
import { getContext, runWithContext } from '@marketing-os/core';
import type { z } from 'zod';
import { createUnavailableStorage } from '@marketing-os/storage';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

type CreateContactImportResponse = z.infer<typeof createContactImportResponseSchema>;

const h = createHarness();
const owner = h.user('owner');
const admin = h.user('admin');
const editor = h.user('editor');
const viewer = h.user('viewer');
const stranger = h.user('stranger');
let businessId: string;
let otherBusinessId: string;

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Imports')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  otherBusinessId = (await h.createBusiness(stranger, 'Other business')).id;
});

afterAll(() => h.close());

const CSV = new TextEncoder().encode('Name,Mobile\r\nAsha,98400 11111\r\n');
const csvBody = (fileName = 'Leads Dec.csv', sizeBytes = CSV.length) => ({
  fileName,
  contentType: 'text/csv',
  sizeBytes,
});
const auth = (user: TestUser) => ['Authorization', `Bearer ${user.token}`] as const;
const path = (rest: string, business = businessId) =>
  `/api/v1/businesses/${business}/contacts${rest}`;
const post = (user: TestUser, rest: string, body: unknown = {}, business = businessId) =>
  request(h.app)
    .post(path(rest, business))
    .set(...auth(user))
    .send(body as object);
const get = (user: TestUser, rest: string, business = businessId) =>
  request(h.app)
    .get(path(rest, business))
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

async function uploaded(user: TestUser = editor): Promise<CreateContactImportResponse> {
  const res = await post(user, '/imports', csvBody());
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const created = res.body as CreateContactImportResponse;
  const put = await fetch(created.upload.url, {
    method: created.upload.method,
    headers: created.upload.headers,
    body: CSV,
  });
  expect(put.status).toBe(200);
  return created;
}

/** What the preview job writes. */
async function makePreviewReady(importId: string) {
  await inBusiness(() =>
    getContext().db.contactImport.update({
      where: { id: importId },
      data: {
        status: 'preview_ready',
        headerRowIndex: 0,
        totalRows: 1,
        preview: {
          sheetName: null,
          columns: [
            { index: 0, header: 'Name' },
            { index: 1, header: 'Mobile' },
          ],
          rows: [['Asha', '98400 11111']],
          totalRows: 1,
          suggestedMapping: [
            {
              column: 0,
              field: 'name',
              confidence: 'high',
              reason: 'The column is called “Name”',
              source: 'header',
            },
            {
              column: 1,
              field: 'phone',
              confidence: 'high',
              reason: 'The column is called “Mobile”',
              source: 'header',
            },
          ],
          headerRowNumber: 1,
          csv: { encoding: 'utf-8', delimiter: ',' },
        },
      },
    }),
  );
}

const START = {
  mapping: [
    { column: 0, field: 'name' },
    { column: 1, field: 'phone' },
  ],
  consent: {
    whatsapp: { basis: 'consented', note: 'Ticked the box on our enquiry form' },
    email: { basis: 'unknown' },
  },
  matchRule: 'skip',
};

describe('import routes', () => {
  it('create: 201 with a server-chosen key, clean-up scheduled, logged without the file name', async () => {
    const res = await post(editor, '/imports', csvBody());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { import: created, upload } = res.body as CreateContactImportResponse;
    expect(created).toMatchObject({
      status: 'uploading',
      fileName: 'Leads Dec.csv',
      preview: null,
      counts: null,
    });
    // files-temp, under the `imports/` lifecycle prefix (expired after 7 days as a backup).
    expect(new URL(upload.url).pathname).toBe(
      `/${String(process.env.STORAGE_TEMP_BUCKET)}/imports/businesses/${businessId}/${created.id}/original.csv`,
    );
    expect(upload.url).not.toContain('Leads');
    expect(JSON.stringify(res.body)).not.toContain('storageKey');
    const { task, activity } = await inBusiness(async () => ({
      task: await getContext().db.scheduledTask.findFirst({
        where: { kind: 'contacts.import_cleanup' },
      }),
      activity: await getContext().db.activityLog.findFirst({ where: { entityId: created.id } }),
    }));
    expect(task?.module).toBe('contacts');
    expect(activity?.metadata).toEqual({ contentType: 'text/csv', sizeBytes: CSV.length });
  });

  it.each([
    [
      'a type not accepted',
      { ...csvBody(), contentType: 'application/pdf' },
      'file_type_not_allowed',
    ],
    ['an extension that does not match', csvBody('contacts.xls'), 'extension_mismatch'],
    ['a file over 20 MB', csvBody('c.csv', 20 * 1024 * 1024 + 1), 'file_too_large'],
  ])('create refuses %s (400)', async (_name, body, code) => {
    const res = await post(editor, '/imports', body);
    expectError(res, 400, 'VALIDATION_ERROR');
    expect(JSON.stringify(res.body)).toContain(code);
  });

  it('create is refused for a Viewer (403) and for another business (404)', async () => {
    expectError(await post(viewer, '/imports', csvBody()), 403, 'FORBIDDEN');
    expectError(await post(owner, '/imports', csvBody(), otherBusinessId), 404, 'NOT_FOUND');
  });

  it('complete queues the preview, refuses twice, and fails an upload that never arrived', async () => {
    const { import: created } = await uploaded();
    const res = await post(editor, `/imports/${created.id}/complete`);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect((res.body as ContactImport).status).toBe('reading');
    const job = await inBusiness(() =>
      getContext().db.outboxEvent.findFirst({
        where: {
          jobName: 'contacts.import_preview',
          jobId: `contact-import-preview-${created.id}`,
        },
      }),
    );
    expect(job?.payload).toMatchObject({ businessId, importId: created.id });
    expectError(await post(editor, `/imports/${created.id}/complete`), 409, 'CONFLICT');

    const missing = (await post(editor, '/imports', csvBody()).expect(201))
      .body as CreateContactImportResponse;
    const failed = await post(editor, `/imports/${missing.import.id}/complete`);
    expect(failed.body as ContactImport).toMatchObject({
      status: 'failed',
      failureReason: 'upload_missing',
    });
  });

  it('complete: Viewer 403, another business 404, unknown or malformed ID 404', async () => {
    const { import: created } = await uploaded();
    expectError(await post(viewer, `/imports/${created.id}/complete`), 403, 'FORBIDDEN');
    expectError(
      await post(stranger, `/imports/${created.id}/complete`, {}, otherBusinessId),
      404,
      'NOT_FOUND',
    );
    expectError(await post(editor, `/imports/${randomUUID()}/complete`), 404, 'NOT_FOUND');
    expectError(await post(editor, '/imports/not-a-uuid/complete'), 404, 'NOT_FOUND');
  });

  it('get and list: any member reads them; the preview carries suggestions and the fields', async () => {
    const { import: created } = await uploaded();
    await makePreviewReady(created.id);
    const one = await get(viewer, `/imports/${created.id}`);
    expect(one.status).toBe(200);
    const body = one.body as ContactImport;
    expect(body.preview?.suggestedMapping[1]).toMatchObject({
      field: 'phone',
      confidence: 'high',
      source: 'header',
    });
    expect(body.preview?.fields.map((f) => f.id)).toContain('leadStatus');
    const list = await get(viewer, '/imports?limit=2');
    expect(list.status).toBe(200);
    const page = list.body as { data: ContactImport[]; nextCursor: string | null };
    expect(page.data).toHaveLength(2);
    expect(page.data.every((item) => item.preview === null)).toBe(true);
    expect(page.nextCursor).not.toBeNull();
    expectError(await get(viewer, '/imports?limit=500'), 400, 'VALIDATION_ERROR');
    expectError(await get(stranger, `/imports/${created.id}`, otherBusinessId), 404, 'NOT_FOUND');
    // Another business's import through this business's URL: 404 too.
    expectError(await get(stranger, `/imports/${created.id}`), 404, 'NOT_FOUND');
  });

  it('start: checks state, mapping and consent; queues the import with the match rule and tag', async () => {
    const { import: created } = await uploaded();
    expectError(await post(editor, `/imports/${created.id}/start`, START), 409, 'CONFLICT');
    await makePreviewReady(created.id);
    const noNote = {
      ...START,
      consent: { whatsapp: { basis: 'consented' }, email: { basis: 'unknown' } },
    };
    expectError(
      await post(editor, `/imports/${created.id}/start`, noNote),
      400,
      'VALIDATION_ERROR',
    );
    const noIdentifier = { ...START, mapping: [{ column: 0, field: 'name' }] };
    expectError(
      await post(editor, `/imports/${created.id}/start`, noIdentifier),
      400,
      'VALIDATION_ERROR',
    );
    const badColumn = { ...START, mapping: [{ column: 9, field: 'phone' }] };
    const bad = await post(editor, `/imports/${created.id}/start`, badColumn);
    expectError(bad, 400, 'VALIDATION_ERROR');
    expect(JSON.stringify(bad.body)).toContain('unknown_column');
    expectError(await post(viewer, `/imports/${created.id}/start`, START), 403, 'FORBIDDEN');
    expectError(
      await post(stranger, `/imports/${created.id}/start`, START, otherBusinessId),
      404,
      'NOT_FOUND',
    );

    const res = await post(editor, `/imports/${created.id}/start`, START);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const started = res.body as ContactImport;
    expect(started).toMatchObject({
      status: 'importing',
      matchRule: 'skip',
      importTag: expect.stringMatching(/^Import \d{1,2} [A-Z][a-z]{2} \d{4}$/) as string,
      consent: {
        whatsapp: { basis: 'consented', note: 'Ticked the box on our enquiry form' },
        email: { basis: 'unknown', note: null },
      },
      counts: { totalRows: 1, processedRows: 0, created: 0, skipped: 0 },
      progressPercent: 0,
    });
    const activity = await inBusiness(() =>
      getContext().db.activityLog.findFirst({
        where: { action: 'contacts.import_started', entityId: created.id },
      }),
    );
    expect(activity?.metadata).toEqual({
      totalRows: 1,
      matchRule: 'skip',
      mappedFields: ['name', 'phone'],
      consent: { whatsapp: 'consented', email: 'unknown' },
    });
  });

  it('cancel: before start it ends at once; while importing it asks the job to stop; ended is 409', async () => {
    const before = await uploaded();
    const res = await post(editor, `/imports/${before.import.id}/cancel`);
    expect((res.body as ContactImport).status).toBe('cancelled');

    const running = await uploaded();
    await makePreviewReady(running.import.id);
    await post(editor, `/imports/${running.import.id}/start`, START).expect(202);
    const asked = await post(editor, `/imports/${running.import.id}/cancel`);
    expect(asked.body as ContactImport).toMatchObject({
      status: 'importing',
      cancelRequested: true,
    });

    expectError(await post(viewer, `/imports/${running.import.id}/cancel`), 403, 'FORBIDDEN');
    expectError(
      await post(stranger, `/imports/${running.import.id}/cancel`, {}, otherBusinessId),
      404,
      'NOT_FOUND',
    );
    await inBusiness(() =>
      getContext().db.contactImport.update({
        where: { id: running.import.id },
        data: { status: 'completed', finishedAt: new Date() },
      }),
    );
    expectError(await post(editor, `/imports/${running.import.id}/cancel`), 409, 'CONFLICT');
  });

  it('error report link: 15 minutes, only in this business, 409 without a report', async () => {
    const { import: created } = await uploaded();
    expectError(await post(editor, `/imports/${created.id}/error-report-link`), 409, 'CONFLICT');
    const key = await inBusiness(async () => {
      const k = await h.storage.write(
        {
          area: 'import-reports',
          objectId: created.id,
          name: 'errors.csv',
          contentType: 'text/csv',
        },
        new TextEncoder().encode('\uFEFFRow,Column,Value,Reason\r\n'),
      );
      await getContext().db.contactImport.update({
        where: { id: created.id },
        data: { status: 'completed', finishedAt: new Date(), errorReportKey: k },
      });
      return k;
    });
    const res = await post(editor, `/imports/${created.id}/error-report-link`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const link = res.body as SignedDownload;
    expect(link.fileName).toBe('Leads Dec - errors.csv');
    expect(Date.parse(link.expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60_000 + 5_000);
    // The key never holds the user's file name (only the download name does).
    expect(new URL(link.url).pathname).toContain(key);
    expect(new URL(link.url).pathname).not.toContain('Leads');
    expect((await fetch(link.url)).status).toBe(200);
    expectError(await post(viewer, `/imports/${created.id}/error-report-link`), 403, 'FORBIDDEN');
    expectError(
      await post(stranger, `/imports/${created.id}/error-report-link`, {}, otherBusinessId),
      404,
      'NOT_FOUND',
    );
  });

  it('a stored key of another business never produces a link (404)', async () => {
    const { import: created } = await uploaded();
    const foreignKey = `import-reports/businesses/${otherBusinessId}/${created.id}/errors.csv`;
    await inBusiness(() =>
      getContext().db.contactImport.update({
        where: { id: created.id },
        data: { status: 'completed', finishedAt: new Date(), errorReportKey: foreignKey },
      }),
    );
    expectError(await post(editor, `/imports/${created.id}/error-report-link`), 404, 'NOT_FOUND');
  });
});

describe('export routes', () => {
  it('create: Admin only, filters validated, job queued, logged without the search text', async () => {
    const res = await post(admin, '/exports', { q: 'asha', leadStatus: ['new', 'contacted'] });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const created = res.body as ContactExport;
    expect(created).toMatchObject({
      status: 'queued',
      jobId: `contact-export-${created.id}`,
      rowCount: null,
    });
    const activity = await inBusiness(() =>
      getContext().db.activityLog.findFirst({
        where: { action: 'contacts.export_requested', entityId: created.id },
      }),
    );
    expect(activity?.metadata).toEqual({
      filters: { hasSearch: true, leadStatus: ['new', 'contacted'] },
    });
    expect(JSON.stringify(activity?.metadata)).not.toContain('asha');

    expectError(await post(admin, '/exports', { leadStatus: ['won'] }), 400, 'VALIDATION_ERROR');
    expectError(
      await post(admin, '/exports', { createdFrom: '2026-12-20', createdTo: '2026-12-01' }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(await post(editor, '/exports', {}), 403, 'FORBIDDEN');
    expectError(await post(viewer, '/exports', {}), 403, 'FORBIDDEN');
    expectError(await post(owner, '/exports', {}, otherBusinessId), 404, 'NOT_FOUND');
    expectError(await post(stranger, '/exports', {}), 404, 'NOT_FOUND');
  });

  it('get, list and link: Admin+, 15-minute link, 409 before ready or after expiry, 404 elsewhere', async () => {
    const created = (await post(owner, '/exports', {}).expect(202)).body as ContactExport;
    expectError(await post(owner, `/exports/${created.id}/link`), 409, 'CONFLICT');
    expect((await get(admin, `/exports/${created.id}`)).status).toBe(200);
    expect(((await get(admin, '/exports')).body as { data: ContactExport[] }).data[0]?.id).toBe(
      created.id,
    );
    expectError(await get(editor, `/exports/${created.id}`), 403, 'FORBIDDEN');
    expectError(await get(editor, '/exports'), 403, 'FORBIDDEN');
    expectError(await get(stranger, `/exports/${created.id}`, otherBusinessId), 404, 'NOT_FOUND');

    await inBusiness(async () => {
      const key = await h.storage.write(
        { area: 'exports', objectId: created.id, name: 'contacts.csv', contentType: 'text/csv' },
        new TextEncoder().encode('\uFEFFName\r\n'),
      );
      await getContext().db.contactExport.update({
        where: { id: created.id },
        data: {
          status: 'completed',
          rowCount: 0,
          storageKey: key,
          fileName: 'leads-2026-12-23.csv',
          fileExpiresAt: new Date(Date.now() + 3600_000),
          finishedAt: new Date(),
        },
      });
    });
    const res = await post(owner, `/exports/${created.id}/link`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const link = res.body as SignedDownload;
    expect(link.fileName).toBe('leads-2026-12-23.csv');
    expect(Date.parse(link.expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60_000 + 5_000);
    expect((await fetch(link.url)).status).toBe(200);
    expectError(await post(editor, `/exports/${created.id}/link`), 403, 'FORBIDDEN');
    expectError(
      await post(stranger, `/exports/${created.id}/link`, {}, otherBusinessId),
      404,
      'NOT_FOUND',
    );

    await inBusiness(() =>
      getContext().db.contactExport.update({
        where: { id: created.id },
        data: { fileExpiresAt: new Date(h.clock.now.getTime() - 1000) },
      }),
    );
    const expired = await post(owner, `/exports/${created.id}/link`);
    expectError(expired, 409, 'CONFLICT');
    expect(JSON.stringify(expired.body)).toContain('export_expired');
  });
});

describe('without storage (no STORAGE_ENDPOINT)', () => {
  const bare = createHarness({ storage: createUnavailableStorage() });
  const user = bare.user('owner');
  let id: string;
  beforeAll(async () => {
    id = (await bare.createBusiness(user, 'No storage')).id;
  });
  afterAll(() => bare.close());

  it('import create and export create answer 503 SERVICE_UNAVAILABLE and leave nothing behind', async () => {
    const auth2 = ['Authorization', `Bearer ${user.token}`] as const;
    const imp = await request(bare.app)
      .post(`/api/v1/businesses/${id}/contacts/imports`)
      .set(...auth2)
      .send(csvBody());
    expectError(imp, 503, 'SERVICE_UNAVAILABLE');
    const exp = await request(bare.app)
      .post(`/api/v1/businesses/${id}/contacts/exports`)
      .set(...auth2)
      .send({});
    expectError(exp, 503, 'SERVICE_UNAVAILABLE');
    const rows = await runWithContext(
      { requestId: 'test', actorType: 'system', database: bare.database, businessId: id },
      async () => [
        await getContext().db.contactImport.count(),
        await getContext().db.contactExport.count(),
      ],
    );
    expect(rows).toEqual([0, 0]);
  });
});
