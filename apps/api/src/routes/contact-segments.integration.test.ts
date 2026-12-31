/**
 * The segment routes (Week 5; D35; contracts shared/segments.ts) against the real app and PostgreSQL. Every route:
 * success, invalid input, each role, another business (404). What the rules match, consent and snapshots are tested in
 * packages/gateway (segments.integration.test.ts).
 */
import {
  contactListSchema,
  contactSchema,
  SEGMENT_LIMITS,
  segmentCountSchema,
  segmentListSchema,
  segmentPreviewSchema,
  segmentSchema,
  segmentSuggestionSchema,
  type Segment,
} from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('sg-owner');
const admin = h.user('sg-admin');
const editor = h.user('sg-editor');
const viewer = h.user('sg-viewer');
const other = h.user('sg-other');
let businessId: string;
let otherId: string;
let tagId: string;

const url = (path = '', id = businessId) => `/api/v1/businesses/${id}/contacts/segments${path}`;
const call = (
  method: 'get' | 'post' | 'patch' | 'delete' | 'put',
  path: string,
  user: TestUser = owner,
  body?: object,
) => {
  const req = request(h.app)
    [method](path)
    .set({ Authorization: `Bearer ${user.token}` });
  return body === undefined ? req : req.send(body);
};
const CITY = { match: 'all', items: [{ field: 'city', op: 'is', values: ['Chennai'] }] };
let n = 0;
async function create(user: TestUser = owner, body: object = {}): Promise<Segment> {
  n += 1;
  const res = await call('post', url(), user, {
    name: `Segment ${String(n)}`,
    rules: CITY,
    ...body,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return segmentSchema.parse(res.body);
}
const contact = async (body: object) => {
  const res = await call('post', `/api/v1/businesses/${businessId}/contacts`, owner, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return contactSchema.parse(res.body);
};

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Segments A')).id;
  otherId = (await h.createBusiness(other, 'Segments B')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  await contact({ name: 'Asha', phone: '98400 71001', city: 'Chennai', tags: ['VIP'] });
  await contact({ name: 'Bala', phone: '98400 71002', city: 'chennai' });
  await contact({ name: 'Chitra', phone: '98400 71003', city: 'Pune' });
  const tags = await call('get', `/api/v1/businesses/${businessId}/contacts/tags`);
  tagId = (tags.body as { data: { id: string }[] }).data[0]?.id ?? '';
}, 60_000);
afterAll(() => h.close());

describe('segments', () => {
  it('a new business starts with the four ready ones, by name; pages by cursor', async () => {
    const all = segmentListSchema.parse((await call('get', url('?limit=100'), viewer)).body);
    const presets = all.data.filter((s) => s.presetKey !== null);
    expect(presets.map((s) => s.name)).toEqual([
      'Customers in the last 90 days',
      'Leads from Meta ads this month',
      'New leads not contacted in 48 hours',
      'No activity in 60 days',
    ]);
    expect(presets.every((s) => s.issues.length === 0 && s.createdBy.type === 'system')).toBe(true);
    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page = segmentListSchema.parse(
        (await call('get', url(`?limit=3${cursor === '' ? '' : `&cursor=${cursor}`}`))).body,
      );
      seen.push(...page.data.map((s) => s.id));
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(all.data.map((s) => s.id));
  });

  it.each([
    ['owner', owner],
    ['admin', admin],
    ['editor', editor],
  ])('%s: create, change, use, delete', async (_role, user) => {
    const segment = await create(user);
    expect(segment).toMatchObject({ rules: CITY, presetKey: null, issues: [] });
    expect(segment.createdBy.type).toBe('user');
    const path = `/${segment.id}`;
    const renamed = await call('patch', url(path), user, { name: `Renamed ${segment.id}` });
    expect(segmentSchema.parse(renamed.body)).toMatchObject({ rules: CITY });
    const count = segmentCountSchema.parse(
      (await call('get', url(`${path}/count?channel=whatsapp`), viewer)).body,
    );
    expect(count).toMatchObject({
      count: 2,
      reachable: { channel: 'whatsapp', allowed: 0, excluded: { no_consent: 2 } },
    });
    const list = contactListSchema.parse(
      (await call('get', url(`${path}/contacts?limit=1`), viewer)).body,
    );
    expect(list.data.map((c) => c.name)).toEqual(['Bala']);
    const next = contactListSchema.parse(
      (await call('get', url(`${path}/contacts?limit=1&cursor=${list.nextCursor ?? ''}`))).body,
    );
    expect([next.data.map((c) => c.name), next.nextCursor]).toEqual([['Asha'], null]);
    expect((await call('delete', url(path), user)).status).toBe(204);
    expectError(await call('get', url(path)), 404, 'NOT_FOUND');
  });

  it('a Viewer reads and previews, and changes nothing', async () => {
    const { id } = await create();
    expect((await call('get', url(`/${id}`), viewer)).status).toBe(200);
    const preview = await call('post', url('/preview'), viewer, { rules: CITY });
    const { count, reachable, contacts } = segmentPreviewSchema.parse(preview.body);
    expect([count, reachable, contacts.map((c) => c.name)]).toEqual([2, null, ['Bala', 'Asha']]);
    for (const res of [
      await call('post', url(), viewer, { name: 'x', rules: CITY }),
      await call('patch', url(`/${id}`), viewer, { name: 'x' }),
      await call('delete', url(`/${id}`), viewer),
    ]) {
      expectError(res, 403, 'FORBIDDEN');
    }
  });

  it('invalid input is 400 and says where', async () => {
    const { id } = await create();
    const unknownTag = {
      match: 'all',
      items: [{ field: 'tag', op: 'any', tagIds: ['0198c0de-0000-7000-8000-000000000001'] }],
    };
    const nested = { match: 'all', items: [{ match: 'any', items: [CITY] }] };
    for (const [method, path, body] of [
      ['post', '', { name: '', rules: CITY }],
      ['post', '', { name: 'x', rules: nested }],
      ['post', '', { name: 'x', rules: CITY, businessId: otherId }],
      ['post', '/preview', { rules: { match: 'all', items: [] } }],
      ['post', '/preview', { rules: CITY, channel: 'sms' }],
      ['patch', `/${id}`, {}],
      ['get', `/${id}/count?channel=pigeon`, undefined],
      ['get', `/${id}/contacts?cursor=x`, undefined],
      ['get', '?limit=0', undefined],
    ] as const) {
      expectError(await call(method, url(path), owner, body), 400, 'VALIDATION_ERROR');
    }
    for (const path of ['', '/preview']) {
      const body = { ...(path === '' ? { name: 'Tagged' } : {}), rules: unknownTag };
      const res = await call('post', url(path), owner, body);
      expectError(res, 400, 'VALIDATION_ERROR');
      expect(JSON.stringify(res.body)).toContain('unknown_tag');
    }
  });

  it('conflicts: a name taken, a tag that is gone, too many', async () => {
    await create(owner, { name: 'Taken' });
    const taken = await call('post', url(), owner, { name: 'taken', rules: CITY });
    expectError(taken, 409, 'CONFLICT');
    expect(JSON.stringify(taken.body)).toContain('segment_name_taken');

    const rules = { match: 'all', items: [{ field: 'tag', op: 'none', tagIds: [tagId] }] };
    const { id } = await create(owner, { rules });
    const removed = await call('delete', `/api/v1/businesses/${businessId}/contacts/tags/${tagId}`);
    expect(removed.status).toBe(204);
    const segment = segmentSchema.parse((await call('get', url(`/${id}`))).body);
    expect(segment.issues.map((i) => i.code)).toEqual(['unknown_tag']);
    const stale = await call('get', url(`/${id}/count`));
    expectError(stale, 409, 'CONFLICT');
    expect(JSON.stringify(stale.body)).toContain('segment_needs_attention');

    const db = h.database.forBusiness(businessId);
    const have = await db.contactSegment.count({ where: { deletedAt: null } });
    await db.contactSegment.createMany({
      data: Array.from({ length: SEGMENT_LIMITS.perBusiness - have }, (_, i) => ({
        businessId,
        name: `Fill ${String(i)}`,
        nameKey: `fill ${String(i)}`,
        rules: CITY,
        createdByType: 'system' as const,
      })),
    });
    const full = await call('post', url(), owner, { name: 'One more', rules: CITY });
    expectError(full, 409, 'CONFLICT');
    expect(JSON.stringify(full.body)).toContain('segment_limit_reached');
    await db.contactSegment.deleteMany({ where: { nameKey: { startsWith: 'fill ' } } });
  });

  it('another business: 404 for every route, with its own ID in our URL and ours in its', async () => {
    const { id } = await create();
    const theirs = await call('get', url('', otherId), other);
    const theirId = segmentListSchema.parse(theirs.body).data[0]?.id ?? '';
    for (const [method, path, body] of [
      ['get', '', undefined],
      ['patch', '', { name: 'Mine' }],
      ['delete', '', undefined],
      ['get', '/count', undefined],
      ['get', '/contacts', undefined],
    ] as const) {
      expectError(await call(method, url(`/${theirId}${path}`), owner, body), 404, 'NOT_FOUND');
      expectError(await call(method, url(`/${id}${path}`), other, body), 404, 'NOT_FOUND');
    }
    expect((await call('get', url(`/${theirId}`, otherId), other)).status).toBe(200);
  });
});

describe('where a contact came from', () => {
  it('a contact added by hand has a manual touch; a sale keeps its two touches', async () => {
    const asha = await contact({ name: 'Touch', phone: '98400 71009' });
    expect(asha.firstTouch).toMatchObject({ source: 'manual', campaignId: null, utm: {} });
    expect(asha.lastTouch).toEqual(asha.firstTouch);
    const db = h.database.forBusiness(businessId);
    const credit = async () => {
      const row = await db.contact.findFirstOrThrow({ where: { id: asha.id } });
      return [row.customerFirstTouchId, row.customerLastTouchId];
    };
    const status = async (body: object) => {
      const path = `/api/v1/businesses/${businessId}/contacts/${asha.id}/lead-status`;
      const res = await call('put', path, owner, body);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    };
    const value = (amountMinor: number) => ({
      status: 'customer',
      customerValue: { amountMinor, currency: 'INR' },
    });
    expect(await credit()).toEqual([null, null]);
    await status(value(1000));
    const sold = [asha.firstTouch?.id, asha.lastTouch?.id];
    expect(await credit()).toEqual(sold);
    // A touch after the sale moves the last touch, never the credit.
    const later = await db.contactTouch.create({
      data: {
        businessId,
        contactId: asha.id,
        source: 'website_form',
        ref: 'lead:later',
        occurredAt: new Date(),
      },
    });
    await db.contact.update({ where: { id: asha.id }, data: { lastTouchId: later.id } });
    await status(value(2000));
    expect(await credit()).toEqual(sold);
    await status({ status: 'lost' });
    expect(await credit()).toEqual([null, null]);
  });
});

describe('suggest a segment from a sentence (D47)', () => {
  const SENTENCE = { sentence: 'A-list people from Chennai who like red' };
  const rule = (part: object) => ({
    field: 'city',
    op: 'is',
    touch: 'last',
    channel: 'whatsapp',
    custom_field: '',
    values: ['Chennai'],
    amount: 0,
    unit: 'days',
    from: '',
    to: '',
    ...part,
  });
  const ANSWER = {
    name: 'A-list in Chennai',
    why: 'I used your tag A-list.',
    match: 'all',
    groups: [
      { match: 'all', rules: [rule({}), rule({ field: 'tag', op: 'any', values: ['T1'] })] },
    ],
    left_out: ['who like red'],
  };
  const suggest = (user: TestUser = owner, body: object = SENTENCE, id = businessId) =>
    call('post', url('/suggest', id), user, body);
  let vip: string;
  beforeAll(async () => {
    // The tests above delete their tag.
    await contact({ name: 'Divya', phone: '98400 71009', city: 'Chennai', tags: ['A-list'] });
    const tags = await call('get', `/api/v1/businesses/${businessId}/contacts/tags?q=A-list`);
    vip = (tags.body as { data: { id: string }[] }).data[0]?.id ?? '';
  });
  beforeEach(() => {
    h.aiProvider.reset();
  });

  it.each([
    ['owner', owner],
    ['admin', admin],
    ['editor', editor],
  ])(
    '%s: gets rules the preview accepts; nothing is saved, no contact is shown to the AI',
    async (_role, user) => {
      h.aiProvider.answerJson(ANSWER);
      const before = await h.database.forBusiness(businessId).contactSegment.count();
      const res = await suggest(user);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const { suggestion, leftOut, credits } = segmentSuggestionSchema.parse(res.body);
      expect(suggestion).toEqual({
        name: ANSWER.name,
        why: ANSWER.why,
        rules: {
          match: 'all',
          items: [
            { field: 'city', op: 'is', values: ['Chennai'] },
            { field: 'tag', op: 'any', tagIds: [vip] },
          ],
        },
      });
      expect([leftOut, credits]).toEqual([['who like red'], 1]);
      const preview = await call('post', url('/preview'), user, { rules: suggestion?.rules });
      expect(segmentPreviewSchema.parse(preview.body).contacts.map((c) => c.name)).toEqual([
        'Divya',
      ]);
      expect(await h.database.forBusiness(businessId).contactSegment.count()).toBe(before);
      const input = h.aiProvider.calls[0]?.input ?? '';
      expect(input).toContain('T1: A-list');
      expect(input).not.toMatch(/Asha|Divya|\+91|98400|Pune/);
    },
  );

  it('is refused before the AI is asked: a Viewer, bad input, another business', async () => {
    expectError(await suggest(viewer), 403, 'FORBIDDEN');
    expectError(await suggest(owner, { sentence: ' a ' }), 400, 'VALIDATION_ERROR');
    expectError(await suggest(owner, { sentence: 'x'.repeat(301) }), 400, 'VALIDATION_ERROR');
    expectError(await suggest(owner, { ...SENTENCE, save: true }), 400, 'VALIDATION_ERROR');
    expectError(await suggest(owner, SENTENCE, otherId), 404, 'NOT_FOUND');
    expect(h.aiProvider.calls).toEqual([]);
  });

  it('never shows the names of another business to the AI', async () => {
    h.aiProvider.answerJson({ ...ANSWER, groups: [] });
    const res = await suggest(other, SENTENCE, otherId);
    expect(segmentSuggestionSchema.parse(res.body).suggestion).toBeNull();
    expect(h.aiProvider.calls[0]?.input).toContain('Tags: none');
  });

  it('says so when AI is down, answers nonsense or is paused by the Owner', async () => {
    h.aiProvider.failWith('unavailable');
    expectError(await suggest(), 503, 'SERVICE_UNAVAILABLE', 'ai_unavailable');
    h.aiProvider.reset();
    const nonsense = {
      ...ANSWER,
      groups: [{ match: 'all', rules: [rule({ values: ['Mumbai'] })] }],
    };
    h.aiProvider.answerJson(nonsense, nonsense);
    expectError(await suggest(), 503, 'SERVICE_UNAVAILABLE', 'ai_answer_unusable');
    const pause = `/api/v1/businesses/${businessId}/ai/pause`;
    expect((await call('put', pause, owner, { paused: true })).status).toBe(200);
    expectError(await suggest(), 409, 'CONFLICT', 'ai_paused_by_owner');
    expect((await call('put', pause, owner, { paused: false })).status).toBe(200);
  });
});
