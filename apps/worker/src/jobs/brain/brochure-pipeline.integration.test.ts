/**
 * The brochure pipeline (Week 2 plan day 9; D20): `brain.brochure_extract` (the file from storage →
 * real type → text in brain_sources, `brain.draft` queued) → `brain.draft` (AI through the fake
 * provider → found items, brochure ready), and `brain.brochure_cleanup`.
 *
 * Real PostgreSQL and object storage (MinIO: `pnpm infra:up`, `pnpm storage:setup`; CI runs both).
 */
import { randomUUIDv7 } from 'node:crypto';
import { getContext } from '@marketing-os/core';
import { brainDraftJob } from '@marketing-os/queue';
import { createS3Storage, storageConfigFromEnv, type Storage } from '@marketing-os/storage';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../../test/brain-harness.js';
import { docxFile, pdfFile } from '../../test/files.js';
import { brainBrochureCleanupHandler, brainBrochureExtractHandler } from './brochure-extract.js';
import { BROCHURE_TYPES } from './brochure-text.js';
import { brainDraftHandler } from './draft.js';

const { database, provider, ai, createBusiness, as, run, base } = createBrainHarness('brochure');

const config = storageConfigFromEnv(process.env);
if (config === undefined) {
  throw new Error(
    'STORAGE_ENDPOINT is not set. Start Docker (pnpm infra:up) and copy .env.example.',
  );
}
const storage: Storage = createS3Storage({ config });
const extractHandler = brainBrochureExtractHandler({ storage });
const cleanupHandler = brainBrochureCleanupHandler({ storage });
const draftHandler = brainDraftHandler({ ai });

afterEach(() => {
  provider.reset();
});
afterAll(async () => {
  await database.close();
});

const NAMES: Record<string, string> = {
  [BROCHURE_TYPES.pdf]: 'original.pdf',
  [BROCHURE_TYPES.docx]: 'original.docx',
  [BROCHURE_TYPES.text]: 'original.txt',
};

/** A brochure row whose file is in storage (as after a completed upload). */
async function brochureWithFile(
  business: TestBusiness,
  bytes: Uint8Array,
  contentType: string,
  status: 'uploading' | 'extracting' = 'extracting',
) {
  const id = randomUUIDv7();
  return as(business, async () => {
    const key = await storage.write(
      { area: 'brochures', objectId: id, name: NAMES[contentType] ?? 'original.pdf', contentType },
      bytes,
    );
    return getContext().db.brainBrochure.create({
      data: {
        id,
        businessId: business.businessId,
        fileName: 'Our Brochure 2026.pdf',
        contentType,
        sizeBytes: bytes.length,
        storageKey: key,
        status,
        createdByUserId: business.userId,
      },
    });
  });
}

async function stateOf(business: TestBusiness, brochureId: string) {
  return as(business, async () => {
    const db = getContext().db;
    const [brochure, sources, items, draftJobs, failed, brain] = await Promise.all([
      db.brainBrochure.findFirst({ where: { id: brochureId } }),
      db.brainSourceText.findMany({ where: { brochureId }, orderBy: { position: 'asc' } }),
      db.brainFoundItem.findMany({ where: { brochureId }, orderBy: { position: 'asc' } }),
      db.outboxEvent.findMany({
        where: {
          jobName: brainDraftJob.name,
          payload: { path: ['brochureId'], equals: brochureId },
        },
      }),
      db.activityLog.findMany({
        where: { action: 'brain.brochure_failed', entityId: brochureId },
      }),
      db.businessBrain.findFirst(),
    ]);
    return { brochure, sources, items, draftJobs, failed, brain };
  });
}

const emptyFields = Object.fromEntries(
  [
    'businessName',
    'tagline',
    'description',
    'industry',
    'differentiator',
    'testimonials',
    'toneOfVoice',
    'offerings',
    'address',
    'openingHours',
    'customers',
    'city',
    'reach',
    'serviceAreas',
    'languages',
  ].map((key) => [key, null]),
);

describe('brochure pipeline', () => {
  it('extracts a PDF, queues brain.draft, and the draft makes it ready with found items', async () => {
    const business = await createBusiness('pdf');
    const brochure = await brochureWithFile(
      business,
      pdfFile(['Sunrise Dental family dentistry', 'Cleaning from Rs 1500']),
      BROCHURE_TYPES.pdf,
    );
    const result = await run(extractHandler, { ...base(business), brochureId: brochure.id });
    expect(result).toEqual({ outcome: 'drafting', rows: 2 });

    const extracted = await stateOf(business, brochure.id);
    expect(extracted.brochure?.status).toBe('extracting');
    expect(extracted.sources.map((row) => [row.title, row.content])).toEqual([
      ['Page 1', 'Sunrise Dental family dentistry'],
      ['Page 2', 'Cleaning from Rs 1500'],
    ]);
    expect(extracted.draftJobs).toHaveLength(1);
    expect(extracted.draftJobs[0]?.payload).toEqual({ ...base(business), brochureId: brochure.id });
    expect(extracted.brochure?.jobId).toBe(extracted.draftJobs[0]?.jobId);

    provider.answerJson({
      fields: { ...emptyFields, businessName: { value: 'Sunrise Dental', confidence: 'high' } },
      services: [
        {
          name: 'Cleaning',
          description: null,
          price: 1500,
          currency: null,
          priceNote: 'from',
          confidence: 'high',
        },
      ],
      offers: [],
      audiences: [],
    });
    const drafted = await run(draftHandler, { ...base(business), brochureId: brochure.id });
    expect(drafted).toEqual({ foundCount: 2, aiCalls: 1 });
    // The file name is never sent to the AI; the brochure text is.
    const call = provider.calls.at(-1);
    expect(JSON.stringify(call)).not.toContain('Our Brochure 2026');
    expect(JSON.stringify(call)).toContain('Cleaning from Rs 1500');

    const ready = await stateOf(business, brochure.id);
    expect(ready.brochure).toMatchObject({ status: 'ready', jobId: null, failureReason: null });
    expect(ready.items.map((item) => [item.targetType, item.targetKey, item.sourceUrl])).toEqual([
      ['field', 'profile.businessName', null],
      ['item', 'service', null],
    ]);
    // Nothing is accepted before the person confirms.
    expect(ready.brain?.fields ?? {}).toEqual({});
  });

  it('reads a DOCX', async () => {
    const business = await createBusiness('docx');
    const brochure = await brochureWithFile(
      business,
      docxFile(['Sunrise Dental', 'Open Monday to Saturday']),
      BROCHURE_TYPES.docx,
    );
    await run(extractHandler, { ...base(business), brochureId: brochure.id });
    const state = await stateOf(business, brochure.id);
    expect(state.sources.map((row) => row.content)).toEqual([
      'Sunrise Dental\n\nOpen Monday to Saturday',
    ]);
    expect(state.draftJobs).toHaveLength(1);
  });

  it.each([
    ['password_protected', () => pdfFile(['secret'], { encrypted: true }), BROCHURE_TYPES.pdf],
    ['wrong_type', () => pdfFile(['a pdf, not a docx']), BROCHURE_TYPES.docx],
    ['no_text', () => pdfFile(['']), BROCHURE_TYPES.pdf],
  ])('fails as %s without queueing the AI', async (reason, bytes, contentType) => {
    const business = await createBusiness(reason.slice(0, 8));
    const brochure = await brochureWithFile(business, bytes(), contentType);
    const result = await run(extractHandler, { ...base(business), brochureId: brochure.id });
    expect(result).toEqual({ outcome: 'failed', reason });

    const state = await stateOf(business, brochure.id);
    expect(state.brochure).toMatchObject({ status: 'failed', failureReason: reason, jobId: null });
    expect(state.brochure?.finishedAt).toBeInstanceOf(Date);
    expect(state.sources).toEqual([]);
    expect(state.draftJobs).toEqual([]);
    expect(state.failed.map((entry) => entry.metadata)).toEqual([{ reason }]);
  });

  it('retries a storage error, then fails as extraction_failed on the last attempt', async () => {
    const business = await createBusiness('flaky');
    const brochure = await brochureWithFile(
      business,
      pdfFile(['hello brochure']),
      BROCHURE_TYPES.pdf,
    );
    const broken = brainBrochureExtractHandler({
      storage: {
        read: () => Promise.reject(new Error('storage down')),
        deleteObject: () => Promise.resolve(),
      },
    });
    const payload = { ...base(business), brochureId: brochure.id };
    await expect(run(broken, payload)).rejects.toThrow('INTERNAL');
    expect((await stateOf(business, brochure.id)).brochure?.status).toBe('extracting');

    await expect(run(broken, payload, { attemptsMade: 4, maxAttempts: 5 })).rejects.toThrow();
    const state = await stateOf(business, brochure.id);
    expect(state.brochure).toMatchObject({ status: 'failed', failureReason: 'extraction_failed' });
  });

  it('leaves a brochure that is not extracting, or of another business, alone', async () => {
    const owner = await createBusiness('owner');
    const other = await createBusiness('other');
    const brochure = await brochureWithFile(owner, pdfFile(['hello brochure']), BROCHURE_TYPES.pdf);
    // Another business's job cannot see the row.
    expect(await run(extractHandler, { ...base(other), brochureId: brochure.id })).toEqual({
      outcome: 'skipped',
    });
    const uploading = await brochureWithFile(
      owner,
      pdfFile(['hello brochure']),
      BROCHURE_TYPES.pdf,
      'uploading',
    );
    expect(await run(extractHandler, { ...base(owner), brochureId: uploading.id })).toEqual({
      outcome: 'skipped',
    });
    expect((await stateOf(owner, brochure.id)).sources).toEqual([]);
  });
});

describe('brochure upload clean-up', () => {
  it('expires an upload never completed and deletes its file', async () => {
    const business = await createBusiness('expire');
    const brochure = await brochureWithFile(
      business,
      pdfFile(['hello brochure']),
      BROCHURE_TYPES.pdf,
      'uploading',
    );
    const payload = { ...base(business), brochureId: brochure.id };
    expect(await run(cleanupHandler, payload)).toEqual({ outcome: 'expired' });
    const state = await stateOf(business, brochure.id);
    expect(state.brochure).toMatchObject({ status: 'failed', failureReason: 'upload_expired' });
    expect(state.failed.map((entry) => entry.metadata)).toEqual([{ reason: 'upload_expired' }]);
    const head = await as(business, () =>
      storage.head(brochure.storageKey as Parameters<Storage['head']>[0]),
    );
    expect(head).toBeNull();
    // A second run (a retry after a storage error) deletes again and logs nothing new.
    expect(await run(cleanupHandler, payload)).toEqual({ outcome: 'expired' });
    expect((await stateOf(business, brochure.id)).failed).toHaveLength(1);
  });

  it('keeps a completed upload and ignores a deleted one', async () => {
    const business = await createBusiness('keep');
    const brochure = await brochureWithFile(
      business,
      pdfFile(['hello brochure']),
      BROCHURE_TYPES.pdf,
    );
    expect(await run(cleanupHandler, { ...base(business), brochureId: brochure.id })).toEqual({
      outcome: 'kept',
    });
    const head = await as(business, () =>
      storage.head(brochure.storageKey as Parameters<Storage['head']>[0]),
    );
    expect(head).not.toBeNull();
    expect(await run(cleanupHandler, { ...base(business), brochureId: randomUUIDv7() })).toEqual({
      outcome: 'gone',
    });
  });
});
