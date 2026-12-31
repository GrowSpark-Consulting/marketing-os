/**
 * Contacts core (Week 2 plan day 11; contracts shared/contacts.ts; D19) against the real app and
 * PostgreSQL: create, edit, list (search with pg_trgm-backed ILIKE, filters, dates in the business
 * timezone, cursor), get, soft delete and restore, lead status, notes and the timeline, tags, custom
 * fields, duplicate flags, consent (history and recording by hand) and "delete my data" (erase).
 *
 * Every route: success, invalid input, wrong role and another business (404). The route-wide
 * isolation suite (business-routes.isolation.test.ts) also covers every contact route.
 */
import { randomUUID } from 'node:crypto';
import type {
  ActivityList,
  ConsentRecord,
  Contact,
  ContactListItem,
  ContactTag,
  ContactTimelineEvent,
  CustomField,
  Duplicate,
} from '@marketing-os/contracts';
import { getContext, runWithContext } from '@marketing-os/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('ct-owner');
const admin = h.user('ct-admin');
const editor = h.user('ct-editor');
const viewer = h.user('ct-viewer');
const otherOwner = h.user('ct-other');
let businessId: string;
let otherBusinessId: string;

type ContactList = { data: ContactListItem[]; nextCursor: string | null };

/** The first validation issue of an error response. */
const firstIssue = (res: { body: unknown }) =>
  (res.body as { error: { details: { issues: { path: string; code: string }[] } } }).error.details
    .issues;

const base = (id = businessId) => `/api/v1/businesses/${id}/contacts`;
const as = (user: TestUser) => ({ Authorization: `Bearer ${user.token}` });
const get = (path: string, user: TestUser = owner) => request(h.app).get(path).set(as(user));
const post = (path: string, user: TestUser = owner, body: object = {}) =>
  request(h.app).post(path).set(as(user)).send(body);
const patch = (path: string, user: TestUser, body: object) =>
  request(h.app).patch(path).set(as(user)).send(body);
const put = (path: string, user: TestUser, body: object) =>
  request(h.app).put(path).set(as(user)).send(body);
const del = (path: string, user: TestUser = owner) => request(h.app).delete(path).set(as(user));

let serial = 0;
/** A distinct valid Indian mobile per call (98400 1xxxx). */
function nextPhone(): string {
  serial += 1;
  return `98400 ${String(10000 + serial).padStart(5, '0')}`;
}

async function create(body: object, user: TestUser = owner, id = businessId): Promise<Contact> {
  const res = await post(base(id), user, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as Contact;
}

async function timeline(contactId: string): Promise<ContactTimelineEvent[]> {
  const res = await get(`${base()}/${contactId}/timeline?limit=100`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as { data: ContactTimelineEvent[] }).data;
}

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Contacts A')).id;
  otherBusinessId = (await h.createBusiness(otherOwner, 'Contacts B')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
}, 60_000);

afterAll(async () => {
  await h.close();
});

describe('create', () => {
  it('normalises the phone to E.164 in the business country and lower-cases the email', async () => {
    const contact = await create(
      { name: 'Asha Rao', phone: '+91 98400-99001', email: '  Asha.Rao@Example.COM ' },
      editor,
    );
    expect(contact).toMatchObject({
      name: 'Asha Rao',
      phone: '+919840099001',
      email: 'asha.rao@example.com',
      source: 'manual',
      leadStatus: 'new',
      customerValue: null,
      tags: [],
      hasOpenDuplicate: false,
      consent: { whatsapp: null, email: null },
      createdBy: { type: 'user', name: 'User ct-editor' },
    });
    const events = await timeline(contact.id);
    expect(events.map((e) => e.type)).toEqual(['contact.created']);
  });

  it('refuses an invalid phone (invalid_phone on phone), and no phone and no email', async () => {
    const bad = await post(base(), owner, { name: 'X', phone: '52345 67890' });
    expectError(bad, 400, 'VALIDATION_ERROR');
    expect(firstIssue(bad)).toEqual([
      expect.objectContaining({ path: 'phone', code: 'invalid_phone' }),
    ]);
    expectError(await post(base(), owner, { name: 'Nobody' }), 400, 'VALIDATION_ERROR');
    expectError(await post(base(), owner, { email: 'not-an-email' }), 400, 'VALIDATION_ERROR');
    expectError(
      await post(base(), owner, { phone: nextPhone(), extra: 1 }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('refuses a Viewer (403) and another business (404)', async () => {
    expectError(await post(base(), viewer, { phone: nextPhone() }), 403, 'FORBIDDEN');
    expectError(await post(base(otherBusinessId), owner, { phone: nextPhone() }), 404, 'NOT_FOUND');
  });

  it('creates tags case-insensitively from names', async () => {
    const a = await create({ phone: nextPhone(), tags: ['VIP', 'Diwali 2026'] });
    const b = await create({ phone: nextPhone(), tags: ['vip'] });
    expect(a.tags).toEqual(['Diwali 2026', 'VIP']);
    expect(b.tags).toEqual(['VIP']);
  });
});

describe('list and search', () => {
  let meera: Contact;
  let ravi: Contact;
  let tagged: Contact;

  beforeAll(async () => {
    meera = await create({ name: 'Meera Krishnan', phone: '98410 22334', city: 'Chennai' });
    ravi = await create({ name: 'Ravi Kumar', email: 'ravi.k@shop.in', city: 'Madurai' });
    tagged = await create({ name: 'Tagged 50% off', phone: nextPhone(), tags: ['Festival'] });
  });

  const ids = (res: { body: unknown }) => (res.body as ContactList).data.map((c) => c.id);

  it('finds by name (2+ characters, case-insensitive), email and phone however it is typed', async () => {
    expect(ids(await get(`${base()}?q=meer`))).toEqual([meera.id]);
    expect(ids(await get(`${base()}?q=RAVI.K`))).toEqual([ravi.id]);
    for (const typed of ['+91 98410-22334', '098410 22334', '9841022334', '98410 22']) {
      expect(ids(await get(`${base()}?q=${encodeURIComponent(typed)}`)), typed).toEqual([meera.id]);
    }
    expectError(await get(`${base()}?q=m`), 400, 'VALIDATION_ERROR');
  });

  it('treats % and _ in the search as text, not wildcards', async () => {
    expect(ids(await get(`${base()}?q=${encodeURIComponent('50%')}`))).toEqual([tagged.id]);
    expect(ids(await get(`${base()}?q=${encodeURIComponent('%%')}`))).toEqual([]);
  });

  it('filters: values of one filter with OR, filters with AND; city case-insensitive', async () => {
    expect(ids(await get(`${base()}?city=chennai`))).toEqual([meera.id]);
    expect(ids(await get(`${base()}?q=ravi&city=Chennai`))).toEqual([]);
    const tags = (await get(`${base()}/tags?q=fest`)).body as { data: ContactTag[] };
    const festival = tags.data[0];
    if (festival === undefined) throw new Error('tag missing');
    expect(ids(await get(`${base()}?tag=${festival.id}`))).toEqual([tagged.id]);
    const sources = ids(await get(`${base()}?source=manual&source=import`));
    expect(sources).toContain(meera.id);
    expect(ids(await get(`${base()}?source=import`))).toEqual([]);
    expect(ids(await get(`${base()}?leadStatus=customer&leadStatus=lost`))).toEqual([]);
    expectError(await get(`${base()}?leadStatus=won`), 400, 'VALIDATION_ERROR');
  });

  it('reads created dates as calendar days in the business timezone, both inclusive', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
      new Date(Date.now() - 86_400_000),
    );
    expect(ids(await get(`${base()}?createdFrom=${today}&createdTo=${today}`))).toContain(meera.id);
    expect(ids(await get(`${base()}?createdTo=${yesterday}`))).toEqual([]);
    expectError(
      await get(`${base()}?createdFrom=${today}&createdTo=${yesterday}`),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('pages newest first with a cursor', async () => {
    const first = (await get(`${base()}?limit=2`)).body as ContactList;
    expect(first.data).toHaveLength(2);
    expect(first.data[0]?.id).toBe(tagged.id);
    expect(first.nextCursor).not.toBeNull();
    const second = (await get(`${base()}?limit=2&cursor=${first.nextCursor ?? ''}`))
      .body as ContactList;
    expect(second.data.map((c) => c.id)).not.toContain(tagged.id);
    expectError(await get(`${base()}?cursor=nope`), 400, 'VALIDATION_ERROR');
  });

  it('every member reads; another business is 404', async () => {
    expect((await get(base(), viewer)).status).toBe(200);
    expectError(await get(base(otherBusinessId)), 404, 'NOT_FOUND');
    expect(ids(await get(base(otherBusinessId), otherOwner))).not.toContain(meera.id);
  });
});

describe('get, edit, timeline and notes', () => {
  it('edits fields, replaces tags and records each change on the timeline', async () => {
    const contact = await create({ name: 'Kavya', phone: nextPhone(), tags: ['Old'] });
    const res = await patch(`${base()}/${contact.id}`, editor, {
      name: 'Kavya S',
      email: 'kavya@example.com',
      city: 'Coimbatore',
      tags: ['New', 'new'],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ name: 'Kavya S', email: 'kavya@example.com', tags: ['New'] });
    const types = (await timeline(contact.id)).map((e) => e.type);
    expect(types).toEqual(
      expect.arrayContaining(['contact.updated', 'tag.added', 'tag.removed', 'contact.created']),
    );
    const updated = (await timeline(contact.id)).find((e) => e.type === 'contact.updated');
    expect(updated?.data).toMatchObject({ changes: { name: { from: 'Kavya', to: 'Kavya S' } } });
    // Clearing the phone is fine while an email remains; clearing both is not.
    expect((await patch(`${base()}/${contact.id}`, owner, { phone: null })).status).toBe(200);
    const both = await patch(`${base()}/${contact.id}`, owner, { email: null });
    expectError(both, 400, 'VALIDATION_ERROR');
    expectError(await patch(`${base()}/${contact.id}`, owner, {}), 400, 'VALIDATION_ERROR');
    expectError(await patch(`${base()}/${contact.id}`, viewer, { city: 'X' }), 403, 'FORBIDDEN');
  });

  it('adds notes (201) and pages the timeline', async () => {
    const contact = await create({ phone: nextPhone() });
    for (const text of ['one', 'two', 'three']) {
      const res = await post(`${base()}/${contact.id}/notes`, editor, { text });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body).toMatchObject({ type: 'note.added', data: { text } });
    }
    const page = (await get(`${base()}/${contact.id}/timeline?limit=2`)).body as {
      data: ContactTimelineEvent[];
      nextCursor: string | null;
    };
    expect(page.data.map((e) => e.data.text)).toEqual(['three', 'two']);
    const rest = (await get(`${base()}/${contact.id}/timeline?cursor=${page.nextCursor ?? ''}`))
      .body as { data: ContactTimelineEvent[] };
    expect(rest.data.map((e) => e.type)).toEqual(['note.added', 'contact.created']);
    expectError(
      await post(`${base()}/${contact.id}/notes`, owner, { text: '' }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await post(`${base()}/${contact.id}/notes`, viewer, { text: 'x' }),
      403,
      'FORBIDDEN',
    );
  });

  it('another business’s contact and an unknown ID are 404 on every contact route', async () => {
    const theirs = await create({ phone: nextPhone() }, otherOwner, otherBusinessId);
    for (const res of [
      await get(`${base()}/${theirs.id}`),
      await patch(`${base()}/${theirs.id}`, owner, { city: 'X' }),
      await get(`${base()}/${theirs.id}/timeline`),
      await post(`${base()}/${theirs.id}/notes`, owner, { text: 'x' }),
      await put(`${base()}/${theirs.id}/lead-status`, owner, { status: 'lost' }),
      await del(`${base()}/${theirs.id}`),
      await post(`${base()}/${theirs.id}/restore`),
      await get(`${base()}/not-a-uuid`),
    ]) {
      expectError(res, 404, 'NOT_FOUND');
    }
    const still = (await get(`${base(otherBusinessId)}/${theirs.id}`, otherOwner)).body as Contact;
    expect(still.city).toBeNull();
  });
});

describe('soft delete and restore (contacts.delete)', () => {
  it('Owner and Admin delete and restore within 30 days; Editors may not', async () => {
    const contact = await create({ phone: nextPhone() });
    expectError(await del(`${base()}/${contact.id}`, editor), 403, 'FORBIDDEN');
    expect((await del(`${base()}/${contact.id}`, admin)).status).toBe(204);
    expectError(await get(`${base()}/${contact.id}`), 404, 'NOT_FOUND');
    expectError(await del(`${base()}/${contact.id}`, admin), 404, 'NOT_FOUND');
    expectError(await post(`${base()}/${contact.id}/restore`, editor), 403, 'FORBIDDEN');
    const restored = await post(`${base()}/${contact.id}/restore`, admin);
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    const types = (await timeline(contact.id)).map((e) => e.type);
    expect(types.slice(0, 2)).toEqual(['contact.restored', 'contact.deleted']);
  });

  it('after 30 days restore is 409 restore_window_passed', async () => {
    const contact = await create({ phone: nextPhone() });
    expect((await del(`${base()}/${contact.id}`)).status).toBe(204);
    const saved = h.clock.now;
    h.clock.now = new Date(saved.getTime() + 31 * 86_400_000);
    try {
      expectError(
        await post(`${base()}/${contact.id}/restore`),
        409,
        'CONFLICT',
        'restore_window_passed',
      );
    } finally {
      h.clock.now = saved;
    }
  });
});

describe('lead status', () => {
  it('moves through the statuses; customer needs a value in the business currency', async () => {
    const contact = await create({ phone: nextPhone() });
    const url = `${base()}/${contact.id}/lead-status`;
    expect((await put(url, editor, { status: 'contacted' })).body).toMatchObject({
      leadStatus: 'contacted',
      customerValue: null,
    });
    expectError(await put(url, editor, { status: 'customer' }), 400, 'VALIDATION_ERROR');
    expectError(
      await put(url, editor, {
        status: 'lost',
        customerValue: { amountMinor: 1, currency: 'INR' },
      }),
      400,
      'VALIDATION_ERROR',
    );
    const usd = await put(url, editor, {
      status: 'customer',
      customerValue: { amountMinor: 1000, currency: 'USD' },
    });
    expectError(usd, 400, 'VALIDATION_ERROR');
    expect(firstIssue(usd)[0]).toMatchObject({ code: 'currency_mismatch' });
    const customer = await put(url, editor, {
      status: 'customer',
      customerValue: { amountMinor: 150000, currency: 'INR' },
    });
    expect(customer.body).toMatchObject({
      leadStatus: 'customer',
      customerValue: { amountMinor: 150000, currency: 'INR' },
    });
    // Moving on clears the value; the timeline keeps it.
    expect((await put(url, editor, { status: 'lost' })).body).toMatchObject({
      leadStatus: 'lost',
      customerValue: null,
    });
    const changes = (await timeline(contact.id)).filter((e) => e.type === 'lead_status.changed');
    expect(changes.map((e) => [e.data.from, e.data.to])).toEqual([
      ['customer', 'lost'],
      ['contacted', 'customer'],
      ['new', 'contacted'],
    ]);
    expect(changes[1]?.data.customerValue).toEqual({ amountMinor: 150000, currency: 'INR' });
    expectError(await put(url, viewer, { status: 'new' }), 403, 'FORBIDDEN');
  });

  it('writes activity entries with IDs and field names only, never personal data', async () => {
    const contact = await create({
      name: 'Secret Person',
      phone: '98400 77777',
      email: 'hide@me.in',
    });
    await patch(`${base()}/${contact.id}`, owner, { name: 'Secret Person 2' });
    await post(`${base()}/${contact.id}/notes`, owner, { text: 'private note text' });
    await put(`${base()}/${contact.id}/lead-status`, owner, {
      status: 'customer',
      customerValue: { amountMinor: 500, currency: 'INR' },
    });
    const log = (
      await get(
        `/api/v1/businesses/${businessId}/activity?entityType=contact&entityId=${contact.id}`,
      )
    ).body as ActivityList;
    expect(log.data.map((e) => e.action).sort()).toEqual([
      'contact.created',
      'contact.lead_status_changed',
      'contact.note_added',
      'contact.updated',
    ]);
    const text = JSON.stringify(log);
    for (const secret of ['Secret Person', '919840077777', 'hide@me.in', 'private note text']) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('tags', () => {
  it('lists alphabetically with active-contact counts and a prefix filter; renames; deletes', async () => {
    const one = await create({ phone: nextPhone(), tags: ['Zeta', 'Alpha'] });
    await create({ phone: nextPhone(), tags: ['alpha'] });
    const list = (await get(`${base()}/tags?q=al`, viewer)).body as { data: ContactTag[] };
    expect(list.data.map((t) => [t.name, t.contactCount])).toEqual([['Alpha', 2]]);
    const alpha = list.data[0];
    if (alpha === undefined) throw new Error('tag missing');

    expectError(await patch(`${base()}/tags/${alpha.id}`, editor, { name: 'A' }), 403, 'FORBIDDEN');
    expectError(
      await patch(`${base()}/tags/${alpha.id}`, admin, { name: '' }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await patch(`${base()}/tags/${alpha.id}`, admin, { name: 'zeta' }),
      409,
      'CONFLICT',
      'tag_name_taken',
    );
    const renamed = await patch(`${base()}/tags/${alpha.id}`, admin, { name: 'Alpha Club' });
    expect(renamed.body).toMatchObject({ name: 'Alpha Club', contactCount: 2 });
    expect(((await get(`${base()}/${one.id}`)).body as Contact).tags).toEqual([
      'Alpha Club',
      'Zeta',
    ]);

    expect((await del(`${base()}/tags/${alpha.id}`, admin)).status).toBe(204);
    expect(((await get(`${base()}/${one.id}`)).body as Contact).tags).toEqual(['Zeta']);
    expect((await timeline(one.id)).some((e) => e.type === 'tag.removed')).toBe(true);
    expectError(await del(`${base()}/tags/${alpha.id}`, admin), 404, 'NOT_FOUND');
    expectError(await get(`${base(otherBusinessId)}/tags`), 404, 'NOT_FOUND');
  });

  it('pages with a cursor', async () => {
    const first = (await get(`${base()}/tags?limit=1`)).body as {
      data: ContactTag[];
      nextCursor: string | null;
    };
    expect(first.data).toHaveLength(1);
    const next = (
      await get(`${base()}/tags?limit=1&cursor=${encodeURIComponent(first.nextCursor ?? '')}`)
    ).body as { data: ContactTag[] };
    expect(next.data[0]?.name).not.toBe(first.data[0]?.name);
  });
});

describe('custom fields', () => {
  let choice: CustomField;

  it('a create sent twice with the same Idempotency-Key makes one field (Week 10)', async () => {
    const key = randomUUID();
    const send = () =>
      post(`${base()}/fields`, admin, { label: 'Sent twice', type: 'text' }).set(
        'Idempotency-Key',
        key,
      );
    const [first, second] = [await send(), await send()];
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect((second.body as CustomField).id).toBe((first.body as CustomField).id);
    expect(
      (await del(`${base()}/fields/${(first.body as CustomField).id}`, admin)).status,
    ).toBeLessThan(300);
  });

  it('Owner and Admin create text, number, date and single choice fields (Editors may not)', async () => {
    expectError(
      await post(`${base()}/fields`, editor, { label: 'Size', type: 'text' }),
      403,
      'FORBIDDEN',
    );
    expectError(
      await post(`${base()}/fields`, admin, { label: 'Plan', type: 'text', choices: ['a'] }),
      400,
      'VALIDATION_ERROR',
    );
    for (const [label, type] of [
      ['Notes', 'text'],
      ['Visits', 'number'],
      ['Birthday', 'date'],
    ] as const) {
      expect((await post(`${base()}/fields`, admin, { label, type })).status).toBe(201);
    }
    const res = await post(`${base()}/fields`, admin, {
      label: 'Plan',
      type: 'single_choice',
      choices: ['Basic', 'Gold'],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    choice = res.body as CustomField;
    expect(choice.choices.map((c) => c.label)).toEqual(['Basic', 'Gold']);
    expectError(
      await post(`${base()}/fields`, admin, { label: 'plan', type: 'text' }),
      409,
      'CONFLICT',
      'custom_field_name_taken',
    );
    const list = (await get(`${base()}/fields`, viewer)).body as { data: CustomField[] };
    expect(list.data.map((f) => f.label)).toEqual(['Notes', 'Visits', 'Birthday', 'Plan']);
  });

  it('checks values against the field type; renaming a choice keeps values; a used choice stays', async () => {
    const fields = ((await get(`${base()}/fields`)).body as { data: CustomField[] }).data;
    const byLabel = (label: string) => fields.find((f) => f.label === label)?.id ?? '';
    const gold = choice.choices[1]?.id ?? '';
    const contact = await create({
      phone: nextPhone(),
      customFields: {
        [byLabel('Visits')]: 3,
        [byLabel('Birthday')]: '1990-05-01',
        [choice.id]: gold,
      },
    });
    expect(contact.customFields).toEqual({
      [byLabel('Visits')]: 3,
      [byLabel('Birthday')]: '1990-05-01',
      [choice.id]: gold,
    });
    for (const [id, value] of [
      [byLabel('Visits'), 'three'],
      [byLabel('Birthday'), '01/05/1990'],
      [choice.id, 'Gold'],
      ['01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1a', 'x'],
    ] as const) {
      const res = await patch(`${base()}/${contact.id}`, owner, { customFields: { [id]: value } });
      expectError(res, 400, 'VALIDATION_ERROR');
      expect(firstIssue(res)[0]?.path).toBe(`customFields.${id}`);
    }
    const cleared = await patch(`${base()}/${contact.id}`, owner, {
      customFields: { [byLabel('Visits')]: null },
    });
    expect(Object.keys((cleared.body as Contact).customFields)).not.toContain(byLabel('Visits'));

    const renamed = await patch(`${base()}/fields/${choice.id}`, admin, {
      choices: [
        { id: choice.choices[0]?.id, label: 'Basic' },
        { id: gold, label: 'Gold+' },
        { label: 'Platinum' },
      ],
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect((renamed.body as CustomField).choices.map((c) => c.label)).toEqual([
      'Basic',
      'Gold+',
      'Platinum',
    ]);
    expectError(
      await patch(`${base()}/fields/${choice.id}`, admin, { choices: [{ label: 'Only' }] }),
      409,
      'CONFLICT',
      'choice_in_use',
    );
    expectError(
      await patch(`${base()}/fields/${byLabel('Notes')}`, admin, { choices: [{ label: 'x' }] }),
      400,
      'VALIDATION_ERROR',
    );

    // Archive: the value is kept but hidden.
    expect((await del(`${base()}/fields/${choice.id}`, admin)).status).toBe(204);
    expect(
      ((await get(`${base()}/${contact.id}`)).body as Contact).customFields,
    ).not.toHaveProperty(choice.id);
    expectError(await del(`${base()}/fields/${choice.id}`, admin), 404, 'NOT_FOUND');
    expectError(
      await patch(`${base(otherBusinessId)}/fields/${byLabel('Notes')}`, owner, { label: 'x' }),
      404,
      'NOT_FOUND',
    );
  });

  it('allows at most 50 active fields', async () => {
    const existing = ((await get(`${base()}/fields`)).body as { data: CustomField[] }).data.length;
    for (let i = existing; i < 50; i += 1) {
      expect(
        (await post(`${base()}/fields`, owner, { label: `F${String(i)}`, type: 'text' })).status,
      ).toBe(201);
    }
    expectError(
      await post(`${base()}/fields`, owner, { label: 'One too many', type: 'text' }),
      409,
      'CONFLICT',
      'custom_field_limit_reached',
    );
  }, 60_000);
});

describe('duplicates (flagged, never merged)', () => {
  it('flags the same normalised phone, lists and counts it, and dismiss sticks for those values', async () => {
    const before = ((await get(`${base()}/duplicates/count`)).body as { open: number }).open;
    const a = await create({ name: 'Dup A', phone: '98400 55501' });
    const b = await create({ name: 'Dup B', phone: '+91 98400-55501' });
    expect(b.hasOpenDuplicate).toBe(true);
    expect(((await get(`${base()}/${a.id}`)).body as Contact).hasOpenDuplicate).toBe(true);
    expect(((await get(`${base()}/duplicates/count`, viewer)).body as { open: number }).open).toBe(
      before + 1,
    );
    const list = (await get(`${base()}/duplicates`, viewer)).body as { data: Duplicate[] };
    const flag = list.data.find((d) => d.contacts.some((c) => c.id === b.id));
    if (flag === undefined) throw new Error('flag missing');
    expect(flag.matchedOn).toEqual(['phone']);
    expect(flag.contacts.map((c) => c.id).sort()).toEqual([a.id, b.id].sort());
    expect((await timeline(a.id)).some((e) => e.type === 'duplicate.flagged')).toBe(true);

    expectError(await post(`${base()}/duplicates/${flag.id}/dismiss`, viewer), 403, 'FORBIDDEN');
    const dismissed = await post(`${base()}/duplicates/${flag.id}/dismiss`, editor);
    expect(dismissed.body).toMatchObject({ status: 'dismissed', dismissedBy: { type: 'user' } });
    expect((await post(`${base()}/duplicates/${flag.id}/dismiss`, editor)).status).toBe(200);
    expect(((await get(`${base()}/${a.id}`)).body as Contact).hasOpenDuplicate).toBe(false);

    // Saving the same phone again does not re-open it; a match on a new value (email) flags again.
    await patch(`${base()}/${b.id}`, owner, { phone: '098400 55501', name: 'Dup B2' });
    expect(((await get(`${base()}/${b.id}`)).body as Contact).hasOpenDuplicate).toBe(false);
    await patch(`${base()}/${a.id}`, owner, { email: 'same@dup.in' });
    const flagged = await patch(`${base()}/${b.id}`, owner, { email: 'Same@Dup.in' });
    expect((flagged.body as Contact).hasOpenDuplicate).toBe(true);
    const dismissedList = (await get(`${base()}/duplicates?status=dismissed`)).body as {
      data: Duplicate[];
    };
    expect(dismissedList.data.map((d) => d.id)).toContain(flag.id);
    expectError(
      await post(`${base(otherBusinessId)}/duplicates/${flag.id}/dismiss`, otherOwner),
      404,
      'NOT_FOUND',
    );
  });

  it('hides a flag when one contact is deleted', async () => {
    const a = await create({ email: 'gone@dup.in' });
    const b = await create({ email: 'gone@dup.in' });
    expect(b.hasOpenDuplicate).toBe(true);
    await del(`${base()}/${a.id}`);
    expect(((await get(`${base()}/${b.id}`)).body as Contact).hasOpenDuplicate).toBe(false);
  });

  it('two saves of the same phone at the same moment still make exactly one flag (serializable)', async () => {
    const phone = '98400 66601';
    const results = await Promise.all([
      post(base(), owner, { name: 'Race 1', phone }),
      post(base(), editor, { name: 'Race 2', phone }),
      post(base(), admin, { name: 'Race 3', phone }),
    ]);
    for (const res of results) expect(res.status, JSON.stringify(res.body)).toBe(201);
    const created = results.map((res) => (res.body as Contact).id);
    const list = (await get(`${base()}/duplicates?limit=100`)).body as { data: Duplicate[] };
    const pairs = list.data
      .filter((d) => d.contacts.every((c) => created.includes(c.id)))
      .map((d) =>
        d.contacts
          .map((c) => c.id)
          .sort()
          .join('|'),
      );
    // Three contacts with one phone: three pairs, each flagged once.
    expect(pairs).toHaveLength(3);
    expect(new Set(pairs).size).toBe(3);
  });
});

describe('consent (history and recording by hand)', () => {
  it('Editors record consent and withdrawals; the latest per channel is on the contact', async () => {
    const contact = await create({ phone: nextPhone(), email: 'consent@example.com' });
    const path = `${base()}/${contact.id}/consents`;
    const granted = await post(path, editor, {
      channel: 'whatsapp',
      status: 'granted',
      wording: 'Agreed on a call, 18 Dec.',
    });
    expect(granted.status, JSON.stringify(granted.body)).toBe(201);
    expect(granted.body).toMatchObject({
      channel: 'whatsapp',
      status: 'granted',
      source: 'manual',
      wording: 'Agreed on a call, 18 Dec.',
      ipAddress: null,
      recordedBy: { type: 'user', userId: expect.any(String) as unknown },
    });
    const withdrawn = await post(path, admin, {
      channel: 'whatsapp',
      status: 'withdrawn',
      wording: 'Asked us to stop on WhatsApp.',
    });
    expect(withdrawn.status).toBe(201);
    await post(path, owner, { channel: 'email', status: 'granted', wording: 'Ticked the box.' });

    const latest = (await get(`${base()}/${contact.id}`)).body as Contact;
    expect(latest.consent.whatsapp).toMatchObject({ status: 'withdrawn' });
    expect(latest.consent.email).toMatchObject({ status: 'granted' });

    const history = (await get(path, viewer)).body as { data: ConsentRecord[] };
    expect(history.data.map((r) => `${r.channel}:${r.status}`)).toEqual([
      'email:granted',
      'whatsapp:withdrawn',
      'whatsapp:granted',
    ]);
    const whatsapp = (await get(`${path}?channel=whatsapp&limit=1`)).body as {
      data: ConsentRecord[];
      nextCursor: string | null;
    };
    expect(whatsapp.data.map((r) => r.status)).toEqual(['withdrawn']);
    const next = (await get(`${path}?channel=whatsapp&limit=1&cursor=${whatsapp.nextCursor ?? ''}`))
      .body as { data: ConsentRecord[]; nextCursor: string | null };
    expect(next.data.map((r) => r.status)).toEqual(['granted']);
    expect(next.nextCursor).toBeNull();

    const events = (await timeline(contact.id)).filter((e) => e.type === 'consent.recorded');
    expect(events.map((e) => e.data)).toEqual([
      { channel: 'email', status: 'granted', source: 'manual' },
      { channel: 'whatsapp', status: 'withdrawn', source: 'manual' },
      { channel: 'whatsapp', status: 'granted', source: 'manual' },
    ]);
    const log = (
      await get(
        `/api/v1/businesses/${businessId}/activity?entityType=contact&entityId=${contact.id}`,
      )
    ).body as ActivityList;
    const recorded = log.data.filter((e) => e.action === 'contact.consent_recorded');
    expect(recorded).toHaveLength(3);
    // The wording (what the person said) stays out of the activity log.
    expect(JSON.stringify(log)).not.toContain('Asked us to stop');
  });

  it('refuses missing wording, an unknown channel, a Viewer, and another business (404)', async () => {
    const contact = await create({ phone: nextPhone() });
    const path = `${base()}/${contact.id}/consents`;
    const noWording = await post(path, owner, { channel: 'whatsapp', status: 'granted' });
    expectError(noWording, 400, 'VALIDATION_ERROR');
    expect(firstIssue(noWording)[0]?.path).toBe('wording');
    expectError(
      await post(path, owner, { channel: 'sms', status: 'granted', wording: 'Said yes.' }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(await get(`${path}?channel=sms`), 400, 'VALIDATION_ERROR');
    expectError(
      await post(path, viewer, { channel: 'email', status: 'granted', wording: 'Said yes.' }),
      403,
      'FORBIDDEN',
    );
    const theirs = await create({ phone: nextPhone() }, otherOwner, otherBusinessId);
    expectError(await get(`${base()}/${theirs.id}/consents`), 404, 'NOT_FOUND');
    expectError(
      await post(`${base()}/${theirs.id}/consents`, owner, {
        channel: 'email',
        status: 'granted',
        wording: 'Said yes.',
      }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('erase ("delete my data": Owner with a recent sign-in)', () => {
  const inBusiness = <T>(fn: () => Promise<T>) =>
    runWithContext(
      { requestId: `test-${randomUUID()}`, actorType: 'system', database: h.database, businessId },
      fn,
    );

  it('hides the contact at once and queues the erase job; it can no longer be restored', async () => {
    const contact = await create({ name: 'Erase Me', phone: nextPhone() });
    const res = await request(h.app)
      .post(`${base()}/${contact.id}/erase`)
      .set(as(owner))
      .set('Idempotency-Key', randomUUID())
      .send({});
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const { jobId } = res.body as { jobId: string };
    expect(Object.keys(res.body as object)).toEqual(['jobId']);

    const event = await inBusiness(() =>
      getContext().db.outboxEvent.findFirst({ where: { jobId } }),
    );
    expect(event).toMatchObject({ jobName: 'contacts.erase' });
    expect(event?.payload).toMatchObject({ businessId, contactId: contact.id });

    expectError(await get(`${base()}/${contact.id}`), 404, 'NOT_FOUND');
    expectError(await post(`${base()}/${contact.id}/restore`), 404, 'NOT_FOUND');
    expectError(await post(`${base()}/${contact.id}/erase`), 404, 'NOT_FOUND');
    const list = (await get(`${base()}?q=Erase%20Me`)).body as ContactList;
    expect(list.data).toEqual([]);

    const log = (
      await get(
        `/api/v1/businesses/${businessId}/activity?entityType=contact&entityId=${contact.id}`,
      )
    ).body as ActivityList;
    expect(log.data.find((e) => e.action === 'contact.erase_requested')?.metadata).toEqual({
      jobId,
    });
    expect(JSON.stringify(log)).not.toContain('Erase Me');
  });

  it('a soft-deleted contact can still be erased', async () => {
    const contact = await create({ phone: nextPhone() });
    expect((await del(`${base()}/${contact.id}`)).status).toBe(204);
    expect((await post(`${base()}/${contact.id}/erase`)).status).toBe(202);
    expectError(await post(`${base()}/${contact.id}/restore`), 404, 'NOT_FOUND');
  });

  it('only the Owner, only with a recent sign-in; another business and unknown IDs are 404', async () => {
    const contact = await create({ phone: nextPhone() });
    const path = `${base()}/${contact.id}/erase`;
    for (const user of [admin, editor, viewer]) {
      expectError(await post(path, user), 403, 'FORBIDDEN', 'role_not_allowed');
    }
    const stale = await request(h.app)
      .post(path)
      .set({ Authorization: `Bearer ${owner.staleToken}` })
      .send({});
    expectError(stale, 403, 'FORBIDDEN', 'reauth_required');
    // Nothing happened: the contact is still there.
    expect((await get(`${base()}/${contact.id}`)).status).toBe(200);

    const theirs = await create({ phone: nextPhone() }, otherOwner, otherBusinessId);
    expectError(await post(`${base()}/${theirs.id}/erase`), 404, 'NOT_FOUND');
    expectError(await post(`${base()}/${randomUUID()}/erase`), 404, 'NOT_FOUND');
    expectError(await post(`${base()}/not-a-uuid/erase`), 404, 'NOT_FOUND');
    expect((await get(`${base(otherBusinessId)}/${theirs.id}`, otherOwner)).status).toBe(200);
  });
});

describe('dashboard contact metrics', () => {
  it('counts active contacts, new leads and customers this month, and their value', async () => {
    const saved = h.clock.now;
    h.clock.now = new Date();
    try {
      const fresh = h.user('ct-dash');
      const id = (await h.createBusiness(fresh, 'Contacts dashboard')).id;
      const summary = async () => {
        const res = await get(`/api/v1/businesses/${id}/dashboard/summary`, fresh);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        return res.body as {
          hasActivity: boolean;
          metrics: Record<string, unknown>;
          nextSteps: { id: string; done: boolean }[];
        };
      };
      const empty = await summary();
      expect(empty.hasActivity).toBe(false);
      expect(empty.nextSteps.find((s) => s.id === 'import_contacts')?.done).toBe(false);

      const a = await create({ phone: nextPhone() }, fresh, id);
      const b = await create({ phone: nextPhone() }, fresh, id);
      const c = await create({ phone: nextPhone() }, fresh, id);
      const leadStatus = (contactId: string, body: object) =>
        put(`${base(id)}/${contactId}/lead-status`, fresh, body);
      expect(
        (
          await leadStatus(a.id, {
            status: 'customer',
            customerValue: { amountMinor: 150000, currency: 'INR' },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await leadStatus(b.id, {
            status: 'customer',
            customerValue: { amountMinor: 50000, currency: 'INR' },
          })
        ).status,
      ).toBe(200);
      // A deleted customer no longer counts anywhere.
      expect((await del(`${base(id)}/${b.id}`, fresh)).status).toBe(204);
      expect((await leadStatus(c.id, { status: 'contacted' })).status).toBe(200);

      const filled = await summary();
      expect(filled.hasActivity).toBe(true);
      expect(filled.metrics).toEqual({
        contacts: 2,
        newLeadsThisMonth: 2,
        customersThisMonth: 1,
        revenueThisMonth: { amountMinor: 150000, currency: 'INR' },
        adSpendThisMonth: { amountMinor: 0, currency: 'INR' },
      });
      expect(filled.nextSteps.find((s) => s.id === 'import_contacts')?.done).toBe(true);
    } finally {
      h.clock.now = saved;
    }
  });
});
