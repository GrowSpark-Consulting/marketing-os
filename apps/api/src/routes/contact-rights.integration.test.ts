/**
 * A person's data, consent proof and the consent audit (D37; contracts shared/contact-rights.ts), with real PostgreSQL
 * and object storage. The job that deletes the files is tested in apps/worker (jobs/contacts/export).
 */
import { randomUUID, randomUUIDv7 } from 'node:crypto';
import type { ActivityList, ConsentAudit, Contact, SignedDownload } from '@marketing-os/contracts';
import { getContext, runWithContext } from '@marketing-os/core';
import { personSections } from '@marketing-os/db';
import { consent, contacts } from '@marketing-os/gateway';
import { createUnavailableStorage } from '@marketing-os/storage';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('cr-owner');
const admin = h.user('cr-admin');
const editor = h.user('cr-editor');
const viewer = h.user('cr-viewer');
const stranger = h.user('cr-stranger');
let businessId: string;
let otherBusinessId: string;
/** Came through a website form, then was changed by hand. */
let asha: string;

const path = (rest: string, id = businessId) => `/api/v1/businesses/${id}/contacts${rest}`;
const as = (user: TestUser) => ({ Authorization: `Bearer ${user.token}` });
const get = (rest: string, user: TestUser = owner, id = businessId) =>
  request(h.app).get(path(rest, id)).set(as(user));
const post = (rest: string, user: TestUser = owner, body: object = {}, id = businessId) =>
  request(h.app).post(path(rest, id)).set(as(user)).send(body);

function inBusiness<T>(fn: () => Promise<T>, id = businessId): Promise<T> {
  return runWithContext(
    {
      requestId: 'contact-rights-test',
      actorType: 'system',
      database: h.database,
      businessId: id,
    },
    fn,
  );
}

async function add(body: object, id = businessId, user: TestUser = owner): Promise<Contact> {
  const res = await post('', user, body, id);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as Contact;
}

async function download(rest: string, user: TestUser = owner) {
  const res = await post(rest, user);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const link = res.body as SignedDownload;
  const file = await fetch(link.url);
  expect(file.status).toBe(200);
  return { link, text: await file.text() };
}

const logged = async (action: string) => {
  const res = await request(h.app)
    .get(`/api/v1/businesses/${businessId}/activity?limit=100`)
    .set(as(owner));
  return (res.body as ActivityList).data.filter((entry) => entry.action === action);
};

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Rights A')).id;
  otherBusinessId = (await h.createBusiness(stranger, 'Rights B')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');

  const lead = await inBusiness(() =>
    contacts.fromWebsiteForm(getContext(), {
      siteId: randomUUIDv7(),
      formId: randomUUIDv7(),
      formName: 'Book a visit',
      submissionId: randomUUID(),
      pagePath: '/visit',
      fields: [
        { label: 'Name', value: 'Asha Rao', contactField: 'name' },
        { label: 'Phone', value: '98400 12345', contactField: 'phone' },
        { label: 'Which day?', value: '=Saturday', contactField: null },
      ],
      consents: [{ channel: 'whatsapp', wording: 'Yes, message me on WhatsApp.' }],
      utm: { source: 'newsletter' },
      ip: '203.0.113.9',
      userAgent: 'Test Browser 1.0',
    }),
  );
  asha = lead.contactId ?? '';
  await post(`/${asha}/notes`, editor, { text: 'Prefers mornings.' });
  // The same number: a duplicate flag that names the other contact.
  await add({ name: 'Somebody Else', phone: '98400 12345' });
  await post(`/${asha}/consents`, editor, {
    channel: 'whatsapp',
    status: 'withdrawn',
    wording: 'Asked us to stop, on the phone.',
  });
}, 60_000);

afterAll(() => h.close());

describe('export my data', () => {
  it('holds everything about the person, for an Admin too, and nothing about anybody else', async () => {
    const { link, text } = await download(`/${asha}/export`, admin);
    expect(link.fileName).toMatch(/^contact-data-\d{4}-\d{2}-\d{2}\.csv$/);
    const minutes = (new Date(link.expiresAt).getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(13);
    expect(minutes).toBeLessThanOrEqual(15);

    for (const expected of [
      'Contact,,Name,Asha Rao',
      'Contact,,Phone,+919840012345',
      'WhatsApp: granted',
      'Yes, message me on WhatsApp.',
      '203.0.113.9',
      'Test Browser 1.0',
      'WhatsApp: withdrawn',
      'Asked us to stop, on the phone.',
      'utm_source: newsletter',
      'Website form,Page: /visit',
      'Which day?: =Saturday',
      'Prefers mornings.',
    ]) {
      expect(text).toContain(expected);
    }
    // No other contact, no team member, no IDs.
    expect(text).not.toContain('Somebody Else');
    expect(text).not.toContain('cr-editor');
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-7/);
  });

  it('has every section the list of business tables names, for a lead from Facebook too (Week 10)', async () => {
    const { id } = await add({ name: 'Complete Person', phone: '98400 54321' });
    await inBusiness(async () => {
      const { db } = getContext();
      const tag = await db.contactTag.create({
        data: { businessId, name: 'Brochure sent', nameKey: 'brochure sent' },
      });
      await db.contactTagLink.create({ data: { businessId, contactId: id, tagId: tag.id } });
      await db.contactConsent.create({
        data: {
          businessId,
          contactId: id,
          channel: 'email',
          status: 'granted',
          source: 'ad_lead',
          wording: 'Yes, email me.',
          recordedByType: 'system',
        },
      });
      await db.contactTouch.create({
        data: {
          businessId,
          contactId: id,
          source: 'meta_lead_ad',
          ref: 'lead:complete',
          occurredAt: new Date(),
        },
      });
      await db.metaLead.create({
        data: {
          businessId,
          metaLeadId: '5009001001',
          metaFormId: '4009001001',
          metaPageId: '2009001001',
          contactId: id,
          contactOutcome: 'matched',
          consentEmail: true,
          via: 'webhook',
          submittedAt: new Date(),
        },
      });
      await db.websiteLead.create({
        data: {
          businessId,
          submissionId: randomUUID(),
          siteId: randomUUID(),
          formId: randomUUID(),
          pagePath: '/complete',
          contactId: id,
          outcome: 'matched',
          submittedAt: new Date(),
        },
      });
    });
    const { text } = await download(`/${id}/export`);
    /** What each table must show of this person. A table without a line here fails: add it, and its section. */
    const shows: Record<string, string> = {
      contact_tag_links: 'Contact,,Tags,Brochure sent',
      contact_consents: 'Yes, email me.',
      contact_events: 'Timeline,',
      contact_touches: 'How they reached us,',
      meta_leads: 'Facebook lead form,Agreed to messages on: Email',
      website_leads: 'Website form,Page: /complete',
    };
    const expected = personSections();
    expect(expected.map((s) => s.table).sort()).toEqual(Object.keys(shows).sort());
    for (const { table, section } of expected) {
      expect(text, table).toContain(shows[table]);
      expect(text, section).toMatch(new RegExp(`^${section},`, 'm'));
    }
  });

  it('is logged without personal data, and its file is deleted after an hour', async () => {
    const before = await logged('contact.data_exported');
    await download(`/${asha}/export`);
    const after = await logged('contact.data_exported');
    expect(after).toHaveLength(before.length + 1);
    expect(after[0]).toMatchObject({ entity: { type: 'contact', id: asha }, metadata: {} });
    const task = await inBusiness(() =>
      getContext().db.scheduledTask.findFirstOrThrow({
        where: { kind: 'contacts.file_cleanup' },
        orderBy: { id: 'desc' },
      }),
    );
    expect(task.hidden).toBe(true);
    const wait = (task.nextRunAt?.getTime() ?? 0) - Date.now();
    expect(wait).toBeGreaterThan(55 * 60_000);
    expect(wait).toBeLessThanOrEqual(60 * 60_000);
    expect(JSON.stringify(task)).not.toContain(asha);
  });

  it('leaves nothing out of a long timeline', async () => {
    const { id } = await add({ name: 'Long Story', email: 'long@example.com' });
    await inBusiness(async () => {
      await getContext().db.contactEvent.createMany({
        data: Array.from({ length: 2100 }, (_, i) => ({
          businessId,
          contactId: id,
          type: 'note.added',
          actorType: 'system' as const,
          data: { text: `entry ${String(i)}.` },
        })),
      });
    });
    const { text } = await download(`/${id}/export`);
    expect(text.match(/entry \d+\./g)).toHaveLength(2100);
  }, 60_000);
});

describe('consent proof', () => {
  it('has every record with exact wording, time, source and IP address, oldest first', async () => {
    const { link, text } = await download(`/${asha}/consents/export`);
    expect(link.fileName).toMatch(/^consent-proof-/);
    const lines = text.trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Exact wording,IP address,Page,Browser');
    expect(lines[1]).toContain('granted');
    expect(lines[1]).toContain(
      'Website form,"Yes, message me on WhatsApp.",203.0.113.9,/visit,Test Browser 1.0',
    );
    expect(lines[1]).toMatch(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/);
    expect(lines[2]).toContain('withdrawn');
    expect(await logged('contact.consent_exported')).not.toHaveLength(0);
  });

  it('is an empty list for a contact without consent', async () => {
    const { id } = await add({ name: 'No Consent', email: 'none@example.com' });
    const { text } = await download(`/${id}/consents/export`);
    expect(text.trim().split('\r\n')).toHaveLength(1);
  });
});

describe('who may', () => {
  const files = [
    ['data', (id: string) => `/${id}/export`],
    ['consent proof', (id: string) => `/${id}/consents/export`],
  ] as const;

  it.each(files)('%s: Owner and Admin only', async (_name, route) => {
    for (const user of [editor, viewer]) {
      expectError(await post(route(asha), user), 403, 'FORBIDDEN');
    }
  });

  it.each(files)(
    '%s: 404 for another business, a deleted and an unknown contact, and a bad ID',
    async (_name, route) => {
      const theirs = await add({ name: 'Theirs', phone: '98400 54321' }, otherBusinessId, stranger);
      const gone = await add({ name: 'Gone', phone: '98400 54322' });
      await request(h.app)
        .delete(path(`/${gone.id}`))
        .set(as(owner));
      for (const id of [theirs.id, gone.id, randomUUIDv7(), 'nope']) {
        expectError(await post(route(id)), 404, 'NOT_FOUND');
      }
      expectError(await post(route(asha), stranger), 404, 'NOT_FOUND');
      expectError(await post(route(asha), stranger, {}, otherBusinessId), 404, 'NOT_FOUND');
    },
  );

  it('the audit: Owner and Admin only, 404 for a stranger', async () => {
    expect((await get('/consent-audit', admin)).status).toBe(200);
    for (const user of [editor, viewer]) {
      expectError(await get('/consent-audit', user), 403, 'FORBIDDEN');
    }
    expectError(await get('/consent-audit', stranger), 404, 'NOT_FOUND');
  });
});

describe('without file storage', () => {
  const bare = createHarness({ storage: createUnavailableStorage() });
  const user = bare.user('cr-bare');
  afterAll(() => bare.close());

  it('answers 503, logs nothing and schedules nothing', async () => {
    const { id } = await bare.createBusiness(user, 'Rights without storage');
    const created = await request(bare.app)
      .post(path('', id))
      .set(as(user))
      .send({ name: 'Asha', phone: '98400 77777' });
    expect(created.status).toBe(201);
    const contact = created.body as Contact;
    for (const rest of ['export', 'consents/export']) {
      expectError(
        await request(bare.app)
          .post(path(`/${contact.id}/${rest}`, id))
          .set(as(user))
          .send({}),
        503,
        'SERVICE_UNAVAILABLE',
      );
    }
    await inBusiness(async () => {
      const { db } = getContext();
      expect(await db.scheduledTask.count({ where: { kind: 'contacts.file_cleanup' } })).toBe(0);
      expect(
        await db.activityLog.count({
          where: { action: { in: ['contact.data_exported', 'contact.consent_exported'] } },
        }),
      ).toBe(0);
    }, id);
  });
});

describe('the consent audit', () => {
  const user = h.user('cr-audit');
  let id: string;
  const audit = async () => {
    const res = await get('/consent-audit', user, id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as ConsentAudit;
  };

  beforeAll(async () => {
    id = (await h.createBusiness(user, 'Rights audit')).id;
  });

  it('is all zero for a new business', async () => {
    const empty = await audit();
    expect(empty).toMatchObject({ timezone: 'Asia/Kolkata', contacts: 0, byMonth: [] });
    expect(empty.channels).toEqual(
      (['whatsapp', 'email'] as const).map((channel) => ({
        channel,
        granted: 0,
        withdrawn: 0,
        none: 0,
        reachable: 0,
      })),
    );
    expect(empty.bySource).toHaveLength(12);
  });

  it('counts people by their latest record, and records by source and local month', async () => {
    const people: string[] = [];
    for (const body of [
      { name: 'Both', phone: '98400 22221', email: 'both@example.com' },
      { name: 'Only email', email: 'only@example.com' },
      { name: 'Withdrew', phone: '98400 22222' },
      { name: 'Silent', phone: '98400 22223' },
      { name: 'Deleted', phone: '98400 22224' },
    ]) {
      people.push((await add(body, id, user)).id);
    }
    const [both = '', onlyEmail = '', withdrew = '', , deleted = ''] = people;
    // 31 October 19:00 UTC is already November in India.
    const november = new Date('2026-10-31T19:00:00Z');
    const october = new Date('2026-10-31T18:00:00Z');
    const december = new Date('2026-12-05T10:00:00Z');
    const record = (
      contactId: string,
      channel: 'whatsapp' | 'email',
      source: 'form' | 'import' | 'manual',
      status: 'granted' | 'withdrawn',
      recordedAt: Date,
    ) => ({
      businessId: id,
      contactId,
      channel,
      source,
      status,
      recordedAt,
      wording: 'Agreed',
      recordedByType: 'system' as const,
    });
    await inBusiness(async () => {
      for (const row of [
        record(both, 'whatsapp', 'form', 'granted', october),
        record(both, 'email', 'form', 'granted', november),
        // Agreed on WhatsApp, but there is no number.
        record(onlyEmail, 'whatsapp', 'import', 'granted', november),
        record(withdrew, 'whatsapp', 'form', 'granted', october),
        record(withdrew, 'whatsapp', 'manual', 'withdrawn', december),
        record(deleted, 'whatsapp', 'form', 'granted', october),
      ]) {
        await getContext().db.contactConsent.create({ data: row });
      }
    }, id);
    await request(h.app)
      .delete(path(`/${deleted}`, id))
      .set(as(user));

    const report = await audit();
    expect(report.contacts).toBe(4);
    expect(report.channels).toEqual([
      { channel: 'whatsapp', granted: 2, withdrawn: 1, none: 1, reachable: 1 },
      { channel: 'email', granted: 1, withdrawn: 0, none: 3, reachable: 1 },
    ]);
    expect(report.bySource.filter((e) => e.granted + e.withdrawn > 0)).toEqual([
      { channel: 'whatsapp', source: 'form', granted: 2, withdrawn: 0 },
      { channel: 'whatsapp', source: 'import', granted: 1, withdrawn: 0 },
      { channel: 'whatsapp', source: 'manual', granted: 0, withdrawn: 1 },
      { channel: 'email', source: 'form', granted: 1, withdrawn: 0 },
    ]);
    expect(report.byMonth).toEqual([
      { month: '2026-10', channel: 'whatsapp', source: 'form', granted: 2, withdrawn: 0 },
      { month: '2026-11', channel: 'whatsapp', source: 'import', granted: 1, withdrawn: 0 },
      { month: '2026-11', channel: 'email', source: 'form', granted: 1, withdrawn: 0 },
      { month: '2026-12', channel: 'whatsapp', source: 'manual', granted: 0, withdrawn: 1 },
    ]);
    // "Reachable" is what the senders' own check allows.
    await inBusiness(async () => {
      for (const { channel, reachable } of report.channels) {
        const { allowed } = await consent.filterEligible(people, channel);
        expect(allowed).toHaveLength(reachable);
      }
    }, id);
  });
});
