import type { SignedUpload } from '@marketing-os/contracts';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEndpoints } from '@/lib/api/endpoints';
import { ApiRequestError, validationIssues } from '@/lib/api/errors';
import { accountHandlers } from './accounts';
import { aiHandlers, MOCK_JOB_TIMING } from './ai';
import { brainHandlers } from './brain';
import { resetMockDb, type MockDb } from './db';

const server = setupServer(...accountHandlers, ...aiHandlers, ...brainHandlers);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterAll(() => {
  server.close();
});

let db: MockDb;
const timing = { ...MOCK_JOB_TIMING };
beforeEach(() => {
  db = resetMockDb();
  Object.assign(MOCK_JOB_TIMING, { queuedMs: 0, runningMs: 0 });
});
afterEach(() => {
  Object.assign(MOCK_JOB_TIMING, timing);
});

const api = createEndpoints(() => Promise.resolve('mock-token'));
let keyCount = 0;
const key = () => `key-${String((keyCount += 1))}`;

function businessNamed(name: string): string {
  const business = db.businesses.find((b) => b.name === name);
  if (!business) throw new Error(`No seeded business ${name}`);
  return business.id;
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Expected a value');
  return value;
}

async function failure(promise: Promise<unknown>): Promise<ApiRequestError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof ApiRequestError)) throw new Error('Expected the request to fail');
  return error;
}

/** PUTs bytes to a signed upload link (fetch: Node has no XHR). */
function put(upload: SignedUpload, bytes: string): Promise<Response> {
  return fetch(upload.url, { method: 'PUT', headers: upload.headers, body: bytes });
}

describe('mock Brain API', () => {
  it('returns every field with the accepted value and the AI draft apart', async () => {
    const brain = await api.getBrain(businessNamed('Sunrise Dental'));
    expect(brain.schemaVersion).toBe(1);
    expect(brain.fields['profile.tagline']).toMatchObject({ value: null, source: null });
    expect(brain.fields['profile.tagline'].draft?.value).toMatch(/family/);
    expect(brain.fields['profile.customers'].value).toBe('Families in Adyar and Besant Nagar.');
    expect(brain.fields['profile.customers'].draft).not.toBeNull();
    expect(brain.pendingDraftCount).toBe(4); // two field drafts, a draft service and audience

    // Viewers read too; a business you are not in is 404 (never 403).
    const fitness = await api.getBrain(businessNamed('Metro Fitness'));
    expect(fitness.fields['profile.businessName'].value).toBeNull();
    const other = await failure(api.getBrain(businessNamed('Lotus Yoga Studio')));
    expect(other.status).toBe(404);
  });

  it('saves a hand edit as accepted and discards the pending draft', async () => {
    const id = businessNamed('Sunrise Dental');
    const before = await api.getBrain(id);
    const draftId = before.fields['profile.customers'].draft?.id ?? '';
    const after = await api.updateBrain(id, {
      fields: { 'profile.customers': 'Families and students.' },
    });
    expect(after.fields['profile.customers']).toMatchObject({
      value: 'Families and students.',
      source: 'person',
      draft: null,
    });
    // The discarded draft is never accepted unseen.
    const late = await failure(api.acceptBrainDrafts(id, { fieldDrafts: [draftId] }, key()));
    expect(late.status).toBe(409);
    expect(late.details).toMatchObject({ reason: 'draft_superseded' });
  });

  it('refuses scanned fields, bad values and Viewers', async () => {
    const id = businessNamed('Sunrise Dental');
    const readOnly = await failure(
      api.updateBrain(id, { fields: { 'website.platform': 'wix' } } as never),
    );
    expect(readOnly.code).toBe('VALIDATION_ERROR');
    expect(validationIssues(readOnly)[0]?.path).toBe('fields.website.platform');
    expect(validationIssues(readOnly)[0]?.code).toBe('field_read_only');
    const tooLong = await failure(
      api.updateBrain(id, { fields: { 'profile.tagline': 'x'.repeat(151) } }),
    );
    expect(validationIssues(tooLong)[0]?.path).toBe('fields.profile.tagline');
    const viewer = await failure(
      api.updateBrain(businessNamed('Metro Fitness'), { fields: { 'locations.city': 'Pune' } }),
    );
    expect(viewer.status).toBe(403);
  });

  it('accepts and rejects drafts by ID or all at once; deciding twice changes nothing', async () => {
    const id = businessNamed('Sunrise Dental');
    const brain = await api.getBrain(id);
    const taglineDraft = brain.fields['profile.tagline'].draft?.id ?? '';
    const accepted = await api.acceptBrainDrafts(id, { fieldDrafts: [taglineDraft] }, key());
    expect(accepted.decidedCount).toBe(1);
    expect(accepted.brain.fields['profile.tagline']).toMatchObject({ source: 'ai', draft: null });
    const again = await api.acceptBrainDrafts(id, { fieldDrafts: [taglineDraft] }, key());
    expect(again.decidedCount).toBe(0);

    const rejected = await api.rejectBrainDrafts(id, { all: true }, key());
    expect(rejected.decidedCount).toBe(3);
    expect(rejected.rejectedItemIds).toHaveLength(2);
    expect(rejected.brain.pendingDraftCount).toBe(0);
    expect(rejected.brain.fields['profile.customers'].value).toBe(
      'Families in Adyar and Besant Nagar.',
    );
  });

  it('counts a field with only a draft as missing', async () => {
    const completeness = await api.getBrainCompleteness(businessNamed('Sunrise Dental'));
    expect(completeness.requiredDone).toBe(completeness.requiredTotal);
    expect(completeness.missingRecommended.map((m) => m.key)).toContain('profile.tagline');
  });

  it('lists, creates, edits, deletes and restores items', async () => {
    const id = businessNamed('Sunrise Dental');
    const created = await api.createBrainService(
      id,
      { name: 'Braces', price: { amountMinor: 4_500_000, currency: 'INR' } },
      key(),
    );
    expect(created).toMatchObject({ kind: 'service', status: 'accepted', priceNote: null });
    const page = await api.listBrainServices(id, { limit: 2 });
    expect(page.data.map((s) => s.name)).toEqual(['Dental check-up', 'Teeth whitening']);
    const rest = await api.listBrainServices(id, { cursor: page.nextCursor ?? '' });
    expect(rest.data.map((s) => s.name)).toEqual(['Braces']);

    // Editing a drafted item accepts it.
    const draft = must(page.data[1]);
    const edited = await api.updateBrainService(id, draft.id, { priceNote: 'from' });
    expect(edited).toMatchObject({ status: 'accepted', source: 'person', priceNote: 'from' });

    await api.deleteBrainService(id, created.id);
    expect((await api.listBrainServices(id)).data).toHaveLength(2);
    const restored = await api.restoreBrainService(id, created.id);
    expect(restored.name).toBe('Braces');

    const badDates = await failure(
      api.createBrainOffer(
        id,
        { title: 'Sale', startsOn: '2026-12-31', endsOn: '2026-12-01' },
        key(),
      ),
    );
    expect(badDates.code).toBe('VALIDATION_ERROR');
    const otherBusiness = await failure(
      api.updateBrainService(businessNamed('Green Leaf Café'), draft.id, { name: 'X' }),
    );
    expect(otherBusiness.status).toBe(404);
  });

  it('writes a draft with AI through a job, one write per field at a time', async () => {
    Object.assign(MOCK_JOB_TIMING, { queuedMs: 60_000, runningMs: 0 });
    const id = businessNamed('Sunrise Dental');
    const { jobId } = await api.writeBrainField(id, 'profile.differentiator', {}, key());
    const busy = await failure(api.writeBrainField(id, 'profile.differentiator', {}, key()));
    expect(busy.details).toMatchObject({ reason: 'ai_write_in_progress', jobId });

    Object.assign(MOCK_JOB_TIMING, { queuedMs: 0, runningMs: 0 });
    const job = await api.getJob(id, jobId);
    expect(job).toMatchObject({ name: 'brain.write', state: 'completed', result: null });
    expect(job.draft?.fieldKey).toBe('profile.differentiator');
    const brain = await api.getBrain(id);
    expect(brain.fields['profile.differentiator']).toMatchObject({ value: null });
    expect(brain.fields['profile.differentiator'].draft?.id).toBe(job.draft?.draftId);

    const notWritable = await failure(api.writeBrainField(id, 'contact.phone', {}, key()));
    expect(notWritable.code).toBe('VALIDATION_ERROR');
  });

  it('completes with no draft when there is nothing to write from', async () => {
    const cafe = businessNamed('Green Leaf Café');
    const { jobId } = await api.writeBrainField(cafe, 'profile.tagline', {}, key());
    const job = await api.getJob(cafe, jobId);
    expect([job.state, job.draft]).toEqual(['completed', null]);
  });
});

describe('mock brochures', () => {
  /** The upload request for a PDF, and the bytes to PUT (kept apart: the request is strict). */
  const pdf = (name = 'menu.pdf', body = '%PDF-1.7 brochure') => ({
    request: { fileName: name, contentType: 'application/pdf', sizeBytes: body.length },
    body,
  });

  it('uploads, reads and confirms a brochure, saving only what was ticked', async () => {
    const id = businessNamed('Sunrise Dental');
    const file = pdf('sunrise-services.pdf');
    const { brochure, upload } = await api.createBrochure(id, file.request, key());
    expect(brochure.status).toBe('uploading');
    expect(upload.url).not.toContain('sunrise-services');
    expect((await put(upload, file.body)).status).toBe(200);

    const extracting = await api.completeBrochure(id, brochure.id, key());
    expect(extracting.status).toBe('extracting');
    const ready = await api.getBrochure(id, brochure.id);
    expect(ready).toMatchObject({ status: 'ready', foundCount: 4 });

    const found = await api.getBrochureFoundItems(id, brochure.id);
    const items = found.groups.flatMap((g) => g.items);
    const phone = items.find((i) => i.label === 'Phone');
    const offerings = items.find((i) => i.label === 'What you sell');
    // Filled field or unsure item: unticked, with the current value shown.
    expect(phone).toMatchObject({
      confidence: 'low',
      selected: false,
      currentValue: '+919840011111',
    });
    expect(offerings).toMatchObject({ selected: false });
    expect(items.find((i) => i.label === 'Service')?.selected).toBe(true);

    const bad = await failure(
      api.confirmBrochureItems(
        id,
        brochure.id,
        { items: [{ id: must(phone).id, value: 'not a phone' }] },
        key(),
      ),
    );
    expect(validationIssues(bad)[0]?.path).toBe('items.0.value');

    const service = must(items.find((i) => i.label === 'Service'));
    const result = await api.confirmBrochureItems(
      id,
      brochure.id,
      { items: [{ id: service.id }] },
      key(),
    );
    expect(result).toMatchObject({ savedFields: 0, savedItems: 1 });
    const twice = await failure(
      api.confirmBrochureItems(id, brochure.id, { items: [{ id: service.id }] }, key()),
    );
    expect(twice.details).toMatchObject({ reason: 'already_confirmed' });
  });

  it('refuses wrong types and sizes when signing, and fake files after upload', async () => {
    const id = businessNamed('Sunrise Dental');
    const exe = await failure(
      api.createBrochure(
        id,
        { fileName: 'x.exe', contentType: 'application/x-msdownload', sizeBytes: 10 },
        key(),
      ),
    );
    expect(validationIssues(exe)[0]?.path).toBe('contentType');
    const huge = await failure(
      api.createBrochure(
        id,
        { fileName: 'x.pdf', contentType: 'application/pdf', sizeBytes: 11 * 1024 * 1024 },
        key(),
      ),
    );
    expect(validationIssues(huge)[0]?.path).toBe('sizeBytes');

    const fake = pdf('fake.pdf', 'MZ not really a pdf');
    const created = await api.createBrochure(id, fake.request, key());
    // Storage refuses a body whose size differs from the signed one.
    expect((await put(created.upload, `${fake.body}!`)).status).toBe(403);
    await put(created.upload, fake.body);
    await api.completeBrochure(id, created.brochure.id, key());
    const failed = await api.getBrochure(id, created.brochure.id);
    expect(failed).toMatchObject({ status: 'failed', failureReason: 'wrong_type' });

    const never = await api.createBrochure(id, pdf('never.pdf').request, key());
    const missing = await api.completeBrochure(id, never.brochure.id, key());
    expect(missing).toMatchObject({ status: 'failed', failureReason: 'upload_missing' });
  });

  it('keeps brochures to their business and to members who may edit', async () => {
    const id = businessNamed('Sunrise Dental');
    const { brochure } = await api.createBrochure(id, pdf().request, key());
    const elsewhere = await failure(api.getBrochure(businessNamed('Green Leaf Café'), brochure.id));
    expect(elsewhere.status).toBe(404);
    const viewer = await failure(
      api.createBrochure(businessNamed('Metro Fitness'), pdf().request, key()),
    );
    expect(viewer.status).toBe(403);
    await api.deleteBrochure(id, brochure.id);
    expect((await failure(api.getBrochure(id, brochure.id))).status).toBe(404);
  });
});
