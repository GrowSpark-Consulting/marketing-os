/**
 * Business Brain routes (Week 2 plan day 8; contracts shared/brain.ts; D17), against the real app,
 * PostgreSQL and pgvector: fields, drafts (accept and reject), completeness, services, offers and
 * audiences, and the search memory (`brain.changed` job: accepted content only, this business only).
 *
 * Every route: success, invalid input, wrong role (Viewer) and another business (404). The
 * route-wide isolation suite (business-routes.isolation.test.ts) also covers every Brain route.
 */
import { searchBrain, syncBrainMemory, type BrainSearchMatch } from '@marketing-os/ai';
import {
  BRAIN_FIELD_KEYS,
  type ActivityList,
  type Brain,
  type BrainCompleteness,
  type BrainDraftDecisionResult,
  type BrainOffer,
  type BrainService,
} from '@marketing-os/contracts';
import { noopErrorReporter, runWithContext, createLogger } from '@marketing-os/core';
import { brainChangedJob, defineJob } from '@marketing-os/queue';
import { deliverOutbox } from '@marketing-os/queue/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('brain-owner');
const editor = h.user('brain-editor');
const viewer = h.user('brain-viewer');
const otherOwner = h.user('brain-other');
let businessId: string;
let otherBusinessId: string;

const base = (id = businessId) => `/api/v1/businesses/${id}/brain`;
const as = (user: TestUser) => ({ Authorization: `Bearer ${user.token}` });
const logger = createLogger({ level: 'silent' });

function get(path: string, user: TestUser) {
  return request(h.app).get(path).set(as(user));
}
function post(path: string, user: TestUser, body: object = {}) {
  return request(h.app).post(path).set(as(user)).send(body);
}
function patch(path: string, user: TestUser, body: object) {
  return request(h.app).patch(path).set(as(user)).send(body);
}

/** A pending AI draft of a field, as Write with AI (day 9) will write it. */
async function insertDraft(business: string, fieldKey: string, value: unknown) {
  return h.database.forBusiness(business).brainDraft.create({
    data: {
      businessId: business,
      fieldKey,
      value: value as string,
      instruction: 'shorter',
      createdByType: 'ai',
    },
  });
}

/** A draft service written by the AI (brochure or website scan, later weeks). */
async function insertDraftService(business: string, name: string) {
  return h.database.forBusiness(business).brainService.create({
    data: { businessId: business, name, status: 'draft', source: 'ai', updatedByType: 'ai' },
  });
}

const brainJob = defineJob(brainChangedJob, ({ jobId }) =>
  syncBrainMemory({ ai: h.ai, store: h.database.brainMemory }, { jobId }),
);

/** Runs the business's pending outbox jobs, `brain.changed` included (as the worker would). */
async function runBrainJobs(business: string): Promise<void> {
  await deliverOutbox(business, [brainJob], {
    database: h.database,
    logger,
    errorReporter: noopErrorReporter,
  });
}

function search(business: string, query: string): Promise<BrainSearchMatch[]> {
  return runWithContext(
    {
      requestId: 'brain-search-test',
      actorType: 'system',
      database: h.database,
      businessId: business,
    },
    () => searchBrain({ ai: h.ai, store: h.database.brainMemory }, query, { limit: 50 }),
  );
}

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Brain clinic')).id;
  otherBusinessId = (await h.createBusiness(otherOwner, 'Brain other')).id;
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
});

afterAll(() => h.close());

describe('GET /brain and completeness', () => {
  it('returns every field, empty, to any member', async () => {
    const res = await get(base(), viewer);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const brain = res.body as Brain;
    expect(brain.schemaVersion).toBe(1);
    expect(Object.keys(brain.fields).sort()).toEqual([...BRAIN_FIELD_KEYS].sort());
    expect(brain.fields['profile.tagline']).toEqual({
      value: null,
      source: null,
      updatedAt: null,
      updatedBy: null,
      draft: null,
    });
  });

  it('completeness starts at 0 with every required field missing', async () => {
    const res = await get(`${base()}/completeness`, viewer);
    expect(res.status).toBe(200);
    const completeness = res.body as BrainCompleteness;
    expect(completeness.requiredDone).toBe(0);
    expect(completeness.percent).toBe(0);
    expect(completeness.missingRequired.map((m) => m.key)).toContain('profile.businessName');
  });

  it('is 404 for a business the caller does not belong to', async () => {
    expectError(await get(base(otherBusinessId), owner), 404, 'NOT_FOUND');
    expectError(await get(`${base(otherBusinessId)}/completeness`, owner), 404, 'NOT_FOUND');
  });
});

describe('PATCH /brain', () => {
  it('saves hand edits as accepted (source person) with who changed them', async () => {
    const res = await patch(base(), editor, {
      fields: {
        'profile.businessName': '  Sunrise Clinic ',
        'profile.industry': 'clinic_health',
        'goals.mainGoal': 'more_calls',
        'tone.voice': ['friendly'],
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const brain = res.body as Brain;
    expect(brain.fields['profile.businessName']).toMatchObject({
      value: 'Sunrise Clinic',
      source: 'person',
      updatedBy: { type: 'user', name: editor.name },
      draft: null,
    });
    expect(brain.fields['tone.voice'].value).toEqual(['friendly']);
  });

  it('clears a field with null and leaves other fields alone', async () => {
    await patch(base(), owner, { fields: { 'profile.tagline': 'Care close to home' } });
    const res = await patch(base(), owner, { fields: { 'profile.tagline': null } });
    const brain = res.body as Brain;
    expect(brain.fields['profile.tagline'].value).toBeNull();
    expect(brain.fields['profile.businessName'].value).toBe('Sunrise Clinic');
  });

  it('refuses invalid input: unknown field, wrong type, read-only field, nothing to change', async () => {
    expectError(
      await patch(base(), owner, { fields: { 'profile.nope': 'x' } }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await patch(base(), owner, { fields: { 'profile.industry': 'spaceships' } }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(await patch(base(), owner, { fields: {} }), 400, 'VALIDATION_ERROR');
    const readOnly = await patch(base(), owner, { fields: { 'website.metaPixel': true } });
    expectError(readOnly, 400, 'VALIDATION_ERROR');
    expect(JSON.stringify(readOnly.body)).toContain('field_read_only');
  });

  it('is 403 for a Viewer and 404 for another business', async () => {
    const body = { fields: { 'profile.tagline': 'x' } };
    expectError(await patch(base(), viewer, body), 403, 'FORBIDDEN');
    expectError(await patch(base(otherBusinessId), owner, body), 404, 'NOT_FOUND');
    const other = await get(base(otherBusinessId), otherOwner);
    expect((other.body as Brain).fields['profile.tagline'].value).toBeNull();
  });

  it('writes the activity log', async () => {
    const res = await get(`/api/v1/businesses/${businessId}/activity?action=brain.updated`, owner);
    const entries = (res.body as ActivityList).data;
    expect(entries.length).toBeGreaterThanOrEqual(2);
    expect(entries.at(-1)?.metadata).toMatchObject({
      fields: expect.arrayContaining(['profile.businessName']) as unknown,
    });
  });
});

describe('drafts: accept and reject', () => {
  it('shows a pending draft without changing the accepted value; a draft alone counts as missing', async () => {
    const draft = await insertDraft(businessId, 'profile.description', 'A family clinic.');
    const brain = (await get(base(), viewer)).body as Brain;
    expect(brain.fields['profile.description']).toMatchObject({
      value: null,
      draft: { id: draft.id, value: 'A family clinic.', instruction: 'shorter' },
    });
    expect(brain.pendingDraftCount).toBeGreaterThanOrEqual(1);
    const completeness = (await get(`${base()}/completeness`, viewer)).body as BrainCompleteness;
    expect(completeness.missingRequired.map((m) => m.key)).toEqual(['profile.description']);
  });

  it('accepts a draft by ID (source ai); the same accept again changes nothing', async () => {
    const brain = (await get(base(), owner)).body as Brain;
    const draftId = brain.fields['profile.description'].draft?.id ?? '';
    const res = await post(`${base()}/drafts/accept`, editor, { fieldDrafts: [draftId] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const result = res.body as BrainDraftDecisionResult;
    expect(result.decidedCount).toBe(1);
    expect(result.brain.fields['profile.description']).toMatchObject({
      value: 'A family clinic.',
      source: 'ai',
      draft: null,
      updatedBy: { type: 'user', name: editor.name },
    });
    const again = await post(`${base()}/drafts/accept`, editor, { fieldDrafts: [draftId] });
    expect((again.body as BrainDraftDecisionResult).decidedCount).toBe(0);
    expectError(
      await post(`${base()}/drafts/reject`, editor, { fieldDrafts: [draftId] }),
      409,
      'CONFLICT',
      'draft_superseded',
    );
    const completeness = (await get(`${base()}/completeness`, viewer)).body as BrainCompleteness;
    expect(completeness.missingRequired).toEqual([]);
    expect(completeness.requiredDone).toBe(completeness.requiredTotal);
  });

  it('a hand edit supersedes the pending draft, which can then not be accepted', async () => {
    const draft = await insertDraft(businessId, 'profile.customers', 'Families nearby.');
    await patch(base(), owner, { fields: { 'profile.customers': 'Parents and children.' } });
    expectError(
      await post(`${base()}/drafts/accept`, owner, { fieldDrafts: [draft.id] }),
      409,
      'CONFLICT',
      'draft_superseded',
    );
    const brain = (await get(base(), owner)).body as Brain;
    expect(brain.fields['profile.customers']).toMatchObject({
      value: 'Parents and children.',
      draft: null,
    });
  });

  it('accepts and rejects draft items; rejected items leave the list', async () => {
    const keep = await insertDraftService(businessId, 'Draft home visit');
    const drop = await insertDraftService(businessId, 'Draft night visit');
    const accepted = await post(`${base()}/drafts/accept`, owner, { items: [keep.id] });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect((accepted.body as BrainDraftDecisionResult).acceptedItems).toEqual([
      expect.objectContaining({ kind: 'service', id: keep.id, status: 'accepted', source: 'ai' }),
    ]);
    const rejected = await post(`${base()}/drafts/reject`, owner, { items: [drop.id] });
    expect((rejected.body as BrainDraftDecisionResult).rejectedItemIds).toEqual([drop.id]);
    const again = await post(`${base()}/drafts/reject`, owner, { items: [drop.id] });
    expect((again.body as BrainDraftDecisionResult).decidedCount).toBe(0);
    const list = (await get(`${base()}/services`, viewer)).body as {
      data: BrainService[];
    };
    expect(list.data.map((s) => s.id)).toContain(keep.id);
    expect(list.data.map((s) => s.id)).not.toContain(drop.id);
  });

  it('rejects every pending draft with { all: true }', async () => {
    await insertDraft(businessId, 'profile.tagline', 'Care close to home');
    await insertDraftService(businessId, 'Draft weekend visit');
    const res = await post(`${base()}/drafts/reject`, owner, { all: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const result = res.body as BrainDraftDecisionResult;
    expect(result.decidedCount).toBe(2);
    expect(result.brain.pendingDraftCount).toBe(0);
    expect(result.brain.fields['profile.tagline'].value).toBeNull();
  });

  it('refuses invalid input, a Viewer, and another business or its draft (404)', async () => {
    expectError(await post(`${base()}/drafts/accept`, owner, {}), 400, 'VALIDATION_ERROR');
    expectError(
      await post(`${base()}/drafts/accept`, owner, { fieldDrafts: ['nope'] }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(await post(`${base()}/drafts/accept`, viewer, { all: true }), 403, 'FORBIDDEN');
    expectError(
      await post(`${base(otherBusinessId)}/drafts/accept`, owner, { all: true }),
      404,
      'NOT_FOUND',
    );
    const otherDraft = await insertDraft(otherBusinessId, 'profile.tagline', 'Other tagline');
    const otherItem = await insertDraftService(otherBusinessId, 'Other draft service');
    expectError(
      await post(`${base()}/drafts/accept`, owner, { fieldDrafts: [otherDraft.id] }),
      404,
      'NOT_FOUND',
    );
    expectError(
      await post(`${base()}/drafts/reject`, owner, { items: [otherItem.id] }),
      404,
      'NOT_FOUND',
    );
    const other = (await get(base(otherBusinessId), otherOwner)).body as Brain;
    expect(other.fields['profile.tagline'].draft?.id).toBe(otherDraft.id);
    expect(other.pendingDraftCount).toBe(2);
  });
});

describe('services, offers and audiences', () => {
  it('creates, lists (paged, filtered), changes, deletes and restores a service', async () => {
    const created = await post(`${base()}/services`, editor, {
      name: 'Home visit',
      description: 'A doctor visits you at home.',
      price: { amountMinor: 150000, currency: 'INR' },
      priceNote: 'from',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const service = created.body as BrainService;
    expect(service).toMatchObject({
      kind: 'service',
      status: 'accepted',
      source: 'person',
      price: { amountMinor: 150000, currency: 'INR' },
      updatedBy: { type: 'user', name: editor.name },
    });

    const page = await get(`${base()}/services?limit=1&status=accepted`, viewer);
    expect(page.status).toBe(200);
    const first = page.body as { data: BrainService[]; nextCursor: string | null };
    expect(first.data).toHaveLength(1);
    expect(first.nextCursor).toBe(first.data[0]?.id);

    const changed = await patch(`${base()}/services/${service.id}`, owner, { price: null });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect((changed.body as BrainService).price).toBeNull();
    expect((changed.body as BrainService).name).toBe('Home visit');

    const removed = await request(h.app).delete(`${base()}/services/${service.id}`).set(as(owner));
    expect(removed.status).toBe(204);
    expectError(
      await patch(`${base()}/services/${service.id}`, owner, { name: 'x' }),
      404,
      'NOT_FOUND',
    );
    const restored = await post(`${base()}/services/${service.id}/restore`, owner);
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect((restored.body as BrainService).id).toBe(service.id);
  });

  it('refuses a restore after 30 days (409 restore_window_passed)', async () => {
    const created = await post(`${base()}/audiences`, owner, { name: 'Night shift workers' });
    const id = (created.body as { id: string }).id;
    await request(h.app).delete(`${base()}/audiences/${id}`).set(as(owner));
    const realNow = h.clock.now;
    h.clock.now = new Date(realNow.getTime() + 31 * 24 * 60 * 60 * 1000);
    try {
      expectError(
        await post(`${base()}/audiences/${id}/restore`, owner),
        409,
        'CONFLICT',
        'restore_window_passed',
      );
    } finally {
      h.clock.now = realNow;
    }
  });

  it('checks offer dates, also when only one date changes', async () => {
    expectError(
      await post(`${base()}/offers`, owner, {
        title: 'Diwali',
        startsOn: '2026-11-10',
        endsOn: '2026-11-01',
      }),
      400,
      'VALIDATION_ERROR',
    );
    const created = await post(`${base()}/offers`, owner, {
      title: 'Diwali',
      startsOn: '2026-11-01',
      endsOn: '2026-11-10',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const offer = created.body as BrainOffer;
    expect(offer).toMatchObject({ startsOn: '2026-11-01', endsOn: '2026-11-10' });
    expectError(
      await patch(`${base()}/offers/${offer.id}`, owner, { endsOn: '2026-10-01' }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('stops at the limit (409 limit_reached)', async () => {
    const business = (await h.createBusiness(owner, 'Brain limits')).id;
    for (let i = 0; i < 20; i += 1) {
      const res = await post(`${base(business)}/audiences`, owner, {
        name: `Audience ${String(i)}`,
      });
      expect(res.status).toBe(201);
    }
    expectError(
      await post(`${base(business)}/audiences`, owner, { name: 'One too many' }),
      409,
      'CONFLICT',
      'limit_reached',
    );
  });

  it('refuses invalid input, a Viewer, and another business (404)', async () => {
    expectError(await post(`${base()}/services`, owner, { name: '' }), 400, 'VALIDATION_ERROR');
    expectError(
      await post(`${base()}/services`, owner, {
        name: 'X',
        price: { amountMinor: -1, currency: 'INR' },
      }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(await get(`${base()}/services?status=nope`, owner), 400, 'VALIDATION_ERROR');
    expectError(await post(`${base()}/services`, viewer, { name: 'X' }), 403, 'FORBIDDEN');
    expectError(
      await post(`${base(otherBusinessId)}/services`, owner, { name: 'X' }),
      404,
      'NOT_FOUND',
    );
    const theirs = await post(`${base(otherBusinessId)}/offers`, otherOwner, { title: 'Theirs' });
    const theirId = (theirs.body as { id: string }).id;
    expectError(
      await patch(`${base()}/offers/${theirId}`, owner, { title: 'Mine' }),
      404,
      'NOT_FOUND',
    );
    expectError(
      await request(h.app).delete(`${base()}/offers/${theirId}`).set(as(owner)),
      404,
      'NOT_FOUND',
    );
    expectError(await post(`${base()}/offers/${theirId}/restore`, owner), 404, 'NOT_FOUND');
    const stillThere = await get(`${base(otherBusinessId)}/offers`, otherOwner);
    expect((stillThere.body as { data: BrainOffer[] }).data).toEqual([
      expect.objectContaining({ id: theirId, title: 'Theirs' }),
    ]);
  });
});

describe('search memory (brain.changed job, pgvector)', () => {
  let a: string;
  let b: string;

  beforeAll(async () => {
    a = (await h.createBusiness(owner, 'Memory A')).id;
    b = (await h.createBusiness(otherOwner, 'Memory B')).id;
    await patch(base(a), owner, {
      fields: { 'profile.description': 'We repair bicycles and sell helmets in Chennai.' },
    });
    await post(`${base(a)}/services`, owner, {
      name: 'Puncture repair',
      description: 'Fixed in 10 minutes.',
    });
    // Drafts are never embedded.
    await insertDraft(a, 'profile.tagline', 'Zebrafish aquarium supplies');
    await insertDraftService(a, 'Zebrafish tank cleaning');
    // Business B has the exact text A will search for.
    await patch(base(b), otherOwner, {
      fields: { 'profile.description': 'Exact secret phrase of business B about bicycles.' },
    });
    await runBrainJobs(a);
    await runBrainJobs(b);
  });

  it('embeds accepted content only', async () => {
    const matches = await search(a, 'bicycles helmets puncture repair');
    const sources = matches.map((m) => m.sourceKey);
    expect(sources).toContain('profile.description');
    expect(sources.some((key) => key.startsWith('service:'))).toBe(true);
    expect(matches.some((m) => m.content.includes('Zebrafish'))).toBe(false);
    expect(sources).not.toContain('profile.tagline');
  });

  it("never returns another business's chunk, even its exact text", async () => {
    const matches = await search(a, 'Exact secret phrase of business B about bicycles.');
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.some((m) => m.content.includes('secret phrase'))).toBe(false);
    const forB = await search(b, 'Exact secret phrase of business B about bicycles.');
    expect(forB[0]?.content).toContain('secret phrase');
    expect(forB.some((m) => m.content.includes('helmets'))).toBe(false);
  });

  it('re-embeds only what changed, and removes deleted content', async () => {
    h.aiProvider.reset();
    await runBrainJobs(a); // Nothing pending: no AI call.
    expect(h.aiProvider.calls.filter((c) => c.kind === 'embed')).toHaveLength(0);

    const services = (await get(`${base(a)}/services`, owner)).body as {
      data: BrainService[];
    };
    const serviceId = services.data[0]?.id ?? '';
    await request(h.app)
      .delete(`${base(a)}/services/${serviceId}`)
      .set(as(owner));
    await patch(base(a), owner, { fields: { 'locations.city': 'Chennai' } });
    h.aiProvider.reset();
    await runBrainJobs(a);
    // One call for the one new field; the description is unchanged and not embedded again.
    expect(h.aiProvider.calls.filter((c) => c.kind === 'embed')).toHaveLength(1);
    const sources = (await search(a, 'puncture repair Chennai')).map((m) => m.sourceKey);
    expect(sources).toContain('locations.city');
    expect(sources).toContain('profile.description');
    expect(sources.some((key) => key.startsWith('service:'))).toBe(false);
  });

  it('accepting a draft embeds it', async () => {
    const brain = (await get(base(a), owner)).body as Brain;
    const draftId = brain.fields['profile.tagline'].draft?.id ?? '';
    await post(`${base(a)}/drafts/accept`, owner, { fieldDrafts: [draftId] });
    await runBrainJobs(a);
    const matches = await search(a, 'Zebrafish aquarium supplies');
    expect(matches[0]).toMatchObject({ sourceKey: 'profile.tagline' });
  });
});
