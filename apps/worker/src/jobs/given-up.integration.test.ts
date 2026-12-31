/**
 * A job that brings its worker down again and again is given up (Week 10, packages/queue define-job.ts). It never
 * reaches its own error handling, so each job says what to close: the person sees "failed" and can start again, where
 * the record used to say "running" for ever (and an import blocked the next one).
 */
import { randomUUIDv7 } from 'node:crypto';
import { getContext } from '@marketing-os/core';
import type { JobDefinition } from '@marketing-os/queue';
import { afterAll, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../test/brain-harness.js';
import { brainBrochureExtractHandler } from './brain/brochure-extract.js';
import { brainDraftHandler } from './brain/draft.js';
import { brainWebsiteScanHandler } from './brain/website-scan.js';
import { brainWriteHandler } from './brain/write.js';
import { contactExportRunHandler } from './contacts/export.js';
import { contactImportPreviewHandler, contactImportRunHandler } from './contacts/import.js';

const { database, createBusiness, as, run, base } = createBrainHarness('given-up');
afterAll(() => database.close());

/** Not one of them may be used: the job itself must not run a fourth time. */
const untouched = new Proxy(
  {},
  {
    get: (_target, name) => () => {
      throw new Error(`${String(name)} was called`);
    },
  },
) as never;

const db = () => getContext().db;
const file = (business: TestBusiness, id: string) => ({
  id,
  businessId: business.businessId,
  fileName: 'people.csv',
  contentType: 'text/csv',
  sizeBytes: 10,
  storageKey: `test/${id}`,
  createdByUserId: business.userId,
});

interface Case {
  name: string;
  definition: JobDefinition;
  /** Makes the record as a running job left it. */
  start(business: TestBusiness, id: string): Promise<unknown>;
  payload(id: string): object;
  read(id: string): Promise<unknown>;
  closed: object;
}

const cases: Case[] = [
  {
    name: 'reading an import file',
    definition: contactImportPreviewHandler({ storage: untouched, ai: untouched }),
    start: (b, id) => db().contactImport.create({ data: { ...file(b, id), status: 'reading' } }),
    payload: (importId) => ({ importId }),
    read: (id) => db().contactImport.findFirst({ where: { id } }),
    closed: { status: 'failed', failureReason: 'unreadable', jobId: null },
  },
  {
    name: 'an import',
    definition: contactImportRunHandler({ storage: untouched, ai: untouched }),
    start: (b, id) => db().contactImport.create({ data: { ...file(b, id), status: 'importing' } }),
    payload: (importId) => ({ importId }),
    read: (id) => db().contactImport.findFirst({ where: { id } }),
    closed: { status: 'failed', failureReason: 'import_failed', jobId: null },
  },
  {
    name: 'an export',
    definition: contactExportRunHandler({ storage: untouched }),
    start: (b, id) =>
      db().contactExport.create({
        data: {
          id,
          businessId: b.businessId,
          filters: {},
          status: 'running',
          createdByUserId: b.userId,
        },
      }),
    payload: (exportId) => ({ exportId }),
    read: (id) => db().contactExport.findFirst({ where: { id } }),
    closed: { status: 'failed', failureReason: 'export_failed', jobId: null },
  },
  {
    name: 'reading a website',
    definition: brainWebsiteScanHandler({ fetcher: untouched }),
    start: (b, id) =>
      db().brainWebsiteScan.create({
        data: {
          id,
          businessId: b.businessId,
          url: 'https://example.com',
          state: 'running',
          createdByUserId: b.userId,
        },
      }),
    payload: (scanId) => ({ scanId }),
    read: (id) => db().brainWebsiteScan.findFirst({ where: { id } }),
    closed: { state: 'failed', failureReason: 'scan_failed' },
  },
  ...[
    brainBrochureExtractHandler({ storage: untouched }),
    brainDraftHandler({ ai: untouched }),
  ].map((definition, i): Case => ({
    name: i === 0 ? 'reading a brochure' : 'suggestions from a brochure',
    definition,
    start: async (b, id) => {
      await db().brainBrochure.create({ data: { ...file(b, id), status: 'extracting' } });
      await db().brainSourceText.create({
        data: {
          businessId: b.businessId,
          brochureId: id,
          position: 0,
          content: 'We fix teeth.',
          contentHash: 'a'.repeat(64),
        },
      });
    },
    payload: (brochureId) => ({ brochureId }),
    read: (id) => db().brainBrochure.findFirst({ where: { id } }),
    closed: { status: 'failed', failureReason: 'extraction_failed' },
  })),
  {
    name: 'Write with AI',
    definition: brainWriteHandler({ ai: untouched }),
    start: (b, id) =>
      db().brainFieldWrite.create({
        data: {
          id,
          businessId: b.businessId,
          fieldKey: 'profile.description',
          jobId: `write-${id}`,
          createdByUserId: b.userId,
        },
      }),
    payload: (writeId) => ({ writeId }),
    read: (id) => db().brainFieldWrite.findFirst({ where: { id } }),
    closed: { active: false },
  },
];

describe('a job given up after its worker died three times', () => {
  it.each(cases)('$name: closed, so the person can start again', async (c) => {
    const business = await createBusiness('b');
    const id = randomUUIDv7();
    await as(business, () => c.start(business, id));
    await expect(
      run(
        c.definition,
        { ...base(business), ...c.payload(id) },
        {
          attemptsMade: 0,
          maxAttempts: 5,
          crashes: 3,
        },
      ),
    ).rejects.toThrow('worker_crashed');
    expect(await as(business, () => c.read(id))).toMatchObject(c.closed);
  });
});
