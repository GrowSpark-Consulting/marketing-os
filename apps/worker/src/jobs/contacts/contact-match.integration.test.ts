/**
 * One contact-matching path (Week 3 plan day 17, D26): an import row and a Meta lead (or a public
 * form) with the same details must do the same to the same contacts. Each case is run twice, in two
 * businesses that start out identical: once as an import batch, once as an enquiry. Real PostgreSQL.
 */
import { randomUUIDv7 } from 'node:crypto';
import { contactTouchSchema } from '@marketing-os/contracts';
import {
  findOrCreateContact,
  getContext,
  type FindOrCreateContactInput,
  type FindOrCreateContactResult,
} from '@marketing-os/core';
import { runSerializable } from '@marketing-os/db';
import { contacts } from '@marketing-os/gateway';
import { afterAll, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../../test/brain-harness.js';
import { writeImportBatch } from './import-batch.js';
import { convertRow } from './import-values.js';

const { database, createBusiness, as } = createBrainHarness('match');
afterAll(() => database.close());

interface Person {
  name?: string;
  phone?: string;
  email?: string;
  city?: string;
}
interface Existing extends Person {
  leadStatus?: 'new' | 'contacted' | 'lost';
  deleted?: boolean;
}

const COLUMNS = ['name', 'phone', 'email', 'city'] as const;

async function seed(label: string, existing: readonly Existing[]): Promise<TestBusiness> {
  const business = await createBusiness(label);
  await as(business, async () => {
    for (const person of existing) {
      await getContext().db.contact.create({
        data: {
          businessId: business.businessId,
          name: person.name ?? null,
          phone: person.phone ?? null,
          email: person.email ?? null,
          city: person.city ?? null,
          leadStatus: person.leadStatus ?? 'new',
          source: 'manual',
          deletedAt: person.deleted === true ? new Date() : null,
          createdByType: 'user',
          createdByUserId: business.userId,
        },
      });
    }
  });
  return business;
}

/** The person as one row of a file, through the import's own reading and writing. */
async function importRow(
  business: TestBusiness,
  person: Person,
  options: { consented?: boolean } = {},
) {
  const importId = randomUUIDv7();
  const record = convertRow(
    1,
    COLUMNS.map((field) => person[field] ?? null),
    {
      country: 'IN',
      currency: 'INR',
      currencyDigits: 2,
      fields: new Map(),
      plan: COLUMNS.map((field, column) => ({ column, field, header: field })),
    },
  );
  await as(business, async () => {
    await getContext().db.contactImport.create({
      data: {
        id: importId,
        businessId: business.businessId,
        fileName: 'people.csv',
        contentType: 'text/csv',
        sizeBytes: 10,
        storageKey: `test/${importId}`,
        status: 'importing',
        totalRows: 1,
        createdByUserId: business.userId,
      },
    });
    const consent = {
      basis: options.consented === true ? 'consented' : 'unknown',
      note: options.consented === true ? 'Ticked on our form' : null,
    };
    await writeImportBatch({
      importId,
      fileName: 'people.csv',
      start: 0,
      records: [record],
      matchRule: 'fill_empty',
      consent: { whatsapp: consent, email: { basis: 'unknown', note: null } },
      importTagName: 'Import',
      currency: 'INR',
      now: new Date(),
    });
  });
}

function enquire(
  business: TestBusiness,
  person: Person,
  extra: Partial<FindOrCreateContactInput> = {},
): Promise<FindOrCreateContactResult> {
  return as(
    business,
    () =>
      runSerializable(getContext().db, (tx) =>
        findOrCreateContact(tx, {
          ...person,
          source: 'ad_lead',
          touch: { source: 'meta_lead_ad', ref: `lead:${randomUUIDv7()}`, occurredAt: new Date() },
          ...extra,
        }),
      ),
    'system',
  );
}

/** Contacts and duplicate flags, without what differs by design (IDs, source, tags, timeline). */
async function state(business: TestBusiness) {
  return as(business, async () => {
    const db = getContext().db;
    const rows = await db.contact.findMany({ orderBy: { id: 'asc' } });
    const index = new Map(rows.map((contact, i) => [contact.id, i]));
    const flags = await db.contactDuplicate.findMany({ orderBy: { id: 'asc' } });
    const events = await db.contactEvent.findMany({ where: { type: 'duplicate.flagged' } });
    return {
      contacts: rows.map((c) => ({
        name: c.name,
        phone: c.phone,
        email: c.email,
        city: c.city,
        leadStatus: c.leadStatus,
      })),
      flags: flags
        .map((f) => ({
          pair: [index.get(f.contactAId), index.get(f.contactBId)],
          matchedPhone: f.matchedPhone,
          matchedEmail: f.matchedEmail,
          status: f.status,
        }))
        .sort((a, b) => JSON.stringify(a.pair).localeCompare(JSON.stringify(b.pair))),
      flaggedOn: events.map((e) => index.get(e.contactId)).sort((a, b) => Number(a) - Number(b)),
    };
  });
}

const ASHA = { name: 'Asha', phone: '+919840011111', email: 'asha@example.com' };

const CASES: { name: string; existing: Existing[]; person: Person; expected: object }[] = [
  {
    name: 'a new person: the phone, email and text are normalised',
    existing: [],
    person: {
      name: '  Asha   Rao ',
      phone: '098400 11111',
      email: ' Asha@Example.COM ',
      city: 'Chennai\n South',
    },
    expected: {
      contacts: [
        {
          name: 'Asha Rao',
          phone: '+919840011111',
          email: 'asha@example.com',
          city: 'Chennai South',
          leadStatus: 'new',
        },
      ],
      flags: [],
    },
  },
  {
    name: 'a foreign number written with its country code but no +',
    existing: [],
    person: { name: 'Sam', phone: '14155552671' },
    expected: { contacts: [expect.objectContaining({ phone: '+14155552671' })] },
  },
  {
    name: 'a phone match fills empty fields and overwrites nothing',
    existing: [{ name: 'Asha', phone: '+919840011111' }],
    person: { name: 'Someone Else', phone: '98400 11111', email: 'new@example.com', city: 'Pune' },
    expected: {
      contacts: [expect.objectContaining({ name: 'Asha', email: 'new@example.com', city: 'Pune' })],
      flags: [],
    },
  },
  {
    name: 'an email match when the phone is new',
    existing: [{ name: 'Asha', email: 'asha@example.com' }],
    person: { phone: '98400 11111', email: 'ASHA@example.com' },
    expected: { contacts: [expect.objectContaining({ phone: '+919840011111' })], flags: [] },
  },
  {
    name: 'an email match keeps a different phone',
    existing: [ASHA],
    person: { phone: '98400 22222', email: 'asha@example.com' },
    expected: { contacts: [expect.objectContaining({ phone: '+919840011111' })], flags: [] },
  },
  {
    name: 'the phone of one contact and the email of another: phone match, pair flagged',
    existing: [ASHA, { name: 'Ravi', phone: '+919840022222', email: 'ravi@example.com' }],
    person: { phone: '98400 11111', email: 'ravi@example.com' },
    expected: {
      contacts: [expect.objectContaining(ASHA), expect.objectContaining({ name: 'Ravi' })],
      flags: [
        { pair: [0, 1], matchedPhone: null, matchedEmail: 'ravi@example.com', status: 'open' },
      ],
      flaggedOn: [0, 1],
    },
  },
  {
    name: 'the same, but the phone match had no email: filled, then flagged',
    existing: [
      { name: 'Asha', phone: '+919840011111' },
      { name: 'Ravi', email: 'ravi@example.com' },
    ],
    person: { phone: '98400 11111', email: 'ravi@example.com' },
    expected: {
      contacts: [
        expect.objectContaining({ name: 'Asha', email: 'ravi@example.com' }),
        expect.objectContaining({ name: 'Ravi', phone: null }),
      ],
      flags: [
        { pair: [0, 1], matchedPhone: null, matchedEmail: 'ravi@example.com', status: 'open' },
      ],
    },
  },
  {
    name: 'two contacts with the same phone: the oldest is used',
    existing: [
      { name: 'First', phone: '+919840011111' },
      { name: 'Second', phone: '+919840011111' },
    ],
    person: { phone: '98400 11111', city: 'Pune' },
    expected: {
      contacts: [
        expect.objectContaining({ name: 'First', city: 'Pune' }),
        expect.objectContaining({ name: 'Second', city: null }),
      ],
    },
  },
  {
    name: 'a deleted contact is not matched',
    existing: [{ ...ASHA, deleted: true }],
    person: ASHA,
    expected: {
      contacts: [expect.objectContaining(ASHA), expect.objectContaining(ASHA)],
      flags: [],
    },
  },
  {
    name: 'an invalid phone is dropped, the email is used',
    existing: [],
    person: { name: 'Mia', phone: '12345', email: 'mia@example.com' },
    expected: { contacts: [expect.objectContaining({ phone: null, email: 'mia@example.com' })] },
  },
  {
    name: 'neither a valid phone nor email: nothing is written',
    existing: [],
    person: { name: 'Nobody', phone: '12345', email: 'not-an-email' },
    expected: { contacts: [], flags: [] },
  },
];

describe('an import row and an enquiry do the same', () => {
  it.each(CASES)('$name', async ({ existing, person, expected }) => {
    const [imported, enquired] = await Promise.all([
      seed('import', existing),
      seed('lead', existing),
    ]);
    await importRow(imported, person);
    await enquire(enquired, person);
    const [a, b] = [await state(imported), await state(enquired)];
    expect(a).toMatchObject(expected);
    expect(b).toEqual(a);
  });
});

describe('what differs by design', () => {
  it('an enquiry brings a Lost contact back to New; an import never does', async () => {
    const lost = [{ ...ASHA, leadStatus: 'lost' as const }];
    const [imported, enquired] = await Promise.all([seed('import', lost), seed('lead', lost)]);
    await importRow(imported, ASHA);
    expect((await state(imported)).contacts[0]?.leadStatus).toBe('lost');
    const result = await enquire(enquired, ASHA);
    expect(result.returning).toEqual({ previousLeadStatus: 'lost', leadStatus: 'new' });
    expect(result.contact?.leadStatus).toBe('new');
    // Enquiring again changes nothing more.
    const again = await enquire(enquired, ASHA);
    expect(again.returning).toEqual({ previousLeadStatus: 'new', leadStatus: 'new' });
  });

  it('consent: a ticked box is always recorded; an import never overrides an existing record', async () => {
    const [imported, enquired] = await Promise.all([seed('import', [ASHA]), seed('lead', [ASHA])]);
    for (const business of [imported, enquired]) {
      await as(business, async () => {
        const db = getContext().db;
        const contact = await db.contact.findFirstOrThrow();
        await db.contactConsent.create({
          data: {
            businessId: business.businessId,
            contactId: contact.id,
            channel: 'whatsapp',
            status: 'withdrawn',
            source: 'manual',
            wording: 'Asked to stop',
            recordedAt: new Date(Date.now() - 60_000),
            recordedByType: 'user',
            recordedByUserId: business.userId,
          },
        });
      });
    }
    const statuses = (business: TestBusiness) =>
      as(business, async () =>
        (await getContext().db.contactConsent.findMany({ orderBy: { recordedAt: 'asc' } })).map(
          (c) => [c.status, c.source, c.wording],
        ),
      );
    await importRow(imported, ASHA, { consented: true });
    expect(await statuses(imported)).toEqual([['withdrawn', 'manual', 'Asked to stop']]);
    // Without consent in the enquiry nothing is inferred from the phone.
    await enquire(enquired, ASHA);
    expect(await statuses(enquired)).toEqual([['withdrawn', 'manual', 'Asked to stop']]);
    await enquire(enquired, ASHA, {
      consents: [{ channel: 'whatsapp', wording: 'Yes, WhatsApp me', source: 'ad_lead' }],
    });
    expect(await statuses(enquired)).toEqual([
      ['withdrawn', 'manual', 'Asked to stop'],
      ['granted', 'ad_lead', 'Yes, WhatsApp me'],
    ]);
  });

  it('ten enquiries of one new person at the same moment make one contact', async () => {
    const business = await seed('race', []);
    const results = await Promise.all(Array.from({ length: 10 }, () => enquire(business, ASHA)));
    expect(results.filter((r) => r.outcome === 'created')).toHaveLength(1);
    expect((await state(business)).contacts).toHaveLength(1);
  });
});

describe('where people came from (D34)', () => {
  const touchesOf = (business: TestBusiness) =>
    as(business, async () => {
      const [contact, ...others] = await getContext().db.contact.findMany({
        include: {
          firstTouch: true,
          lastTouch: true,
          touches: { orderBy: { occurredAt: 'asc' } },
          events: { orderBy: { id: 'asc' } },
        },
      });
      expect(others).toEqual([]);
      if (contact === undefined) throw new Error('no contact');
      return contact;
    });
  const byForm = (business: TestBusiness, person: Person) =>
    as(
      business,
      () =>
        contacts.fromWebsiteForm(getContext(), {
          submissionId: randomUUIDv7(),
          siteId: randomUUIDv7(),
          formId: randomUUIDv7(),
          formName: 'Contact',
          pagePath: '/',
          fields: [
            { label: 'Phone', value: person.phone ?? '', contactField: 'phone' },
            { label: 'Email', value: person.email ?? '', contactField: 'email' },
          ],
          consents: [],
          utm: null,
          ip: null,
          userAgent: null,
        }),
      'system',
    );
  const byChannel = (business: TestBusiness, channel: 'whatsapp' | 'manual', person: Person) =>
    as(
      business,
      () =>
        contacts.fromChannel(getContext(), {
          channel,
          identifiers: { phone: person.phone, email: person.email },
          source: channel,
          touch: { ref: randomUUIDv7(), occurredAt: new Date().toISOString() },
        }),
      'system',
    );
  const SOURCES: Record<string, (business: TestBusiness, person: Person) => Promise<unknown>> = {
    'Meta lead': (b, person) => enquire(b, person),
    'website form': byForm,
    import: (b, person) => importRow(b, person),
    WhatsApp: (b, person) => byChannel(b, 'whatsapp', person),
    'by hand': (b, person) => byChannel(b, 'manual', person),
  };
  const names = Object.keys(SOURCES);

  // Every source once as the first one, then all others.
  it.each(names)('%s first, then every other source: one contact, five touches', async (first) => {
    const business = await seed('sources', []);
    const order = [first, ...names.filter((name) => name !== first)];
    // The phone in every way people write it.
    const written = ['+919840011111', '098400 11111', '98400-11111', '919840011111', '9840011111'];
    for (const [i, name] of order.entries()) {
      // WhatsApp always gives the number in full.
      const phone = name === 'WhatsApp' ? '919840011111' : (written[i] ?? '');
      await SOURCES[name]?.(business, { phone, email: 'Asha@Example.com' });
    }
    const contact = await touchesOf(business);
    expect(contact.phone).toBe('+919840011111');
    expect(contact.touches.map((t) => t.source).sort()).toEqual([
      'import',
      'manual',
      'meta_lead_ad',
      'website_form',
      'whatsapp',
    ]);
    expect(contact.firstTouchId).toBe(contact.touches[0]?.id);
    expect(contact.lastTouchId).toBe(contact.touches.at(-1)?.id);
    expect((await state(business)).flags).toEqual([]);
  });

  it.each(names)('%s: phone of one contact, email of another → one flagged pair', async (name) => {
    const business = await seed('pair', [
      ASHA,
      { name: 'Ravi', phone: '+919840022222', email: 'ravi@example.com' },
    ]);
    await SOURCES[name]?.(business, { phone: '919840011111', email: 'ravi@example.com' });
    const { contacts: left, flags } = await state(business);
    expect(left).toHaveLength(2);
    expect(flags).toEqual([
      { pair: [0, 1], matchedPhone: null, matchedEmail: 'ravi@example.com', status: 'open' },
    ]);
  });

  it('an import is a touch in the timeline like any other, stored once per import', async () => {
    const business = await seed('import-touch', []);
    await importRow(business, ASHA);
    const contact = await touchesOf(business);
    const touches = contact.events.flatMap((e) => {
      const { touch } = e.data as { touch?: unknown };
      return touch === undefined ? [] : [[e.type, contactTouchSchema.parse(touch)] as const];
    });
    expect(touches).toEqual([
      ['contact.imported', expect.objectContaining({ id: contact.firstTouchId, source: 'import' })],
    ]);
    // Never a lead (D24).
    expect(contact.leadStatus).toBe('new');
    expect(contact.events.map((e) => e.type)).not.toContain('ad_lead.received');
  });

  it('an earlier touch that arrives late becomes the first, never the last', async () => {
    const business = await seed('late', []);
    const at = (occurredAt: string, ref: string) =>
      enquire(business, ASHA, {
        touch: { source: 'meta_lead_ad', ref, occurredAt: new Date(occurredAt) },
      });
    const middle = await at('2026-12-10T00:00:00Z', 'a');
    const early = await at('2026-12-01T00:00:00Z', 'b');
    const late = await at('2026-12-20T00:00:00Z', 'c');
    const between = await at('2026-12-15T00:00:00Z', 'd');
    // The same event again is the same touch.
    expect((await at('2026-12-20T00:00:00Z', 'c')).touchId).toBe(late.touchId);
    const contact = await touchesOf(business);
    expect([contact.firstTouchId, contact.lastTouchId]).toEqual([early.touchId, late.touchId]);
    expect(contact.touches.map((t) => t.id)).toEqual([
      early.touchId,
      middle.touchId,
      between.touchId,
      late.touchId,
    ]);
  });
});
