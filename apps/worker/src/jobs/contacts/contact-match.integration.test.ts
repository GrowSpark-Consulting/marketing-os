/**
 * One contact-matching path (Week 3 plan day 17, D26): an import row and a Meta lead (or a public
 * form) with the same details must do the same to the same contacts. Each case is run twice, in two
 * businesses that start out identical: once as an import batch, once as an enquiry. Real PostgreSQL.
 */
import { randomUUIDv7 } from 'node:crypto';
import {
  findOrCreateContact,
  getContext,
  type FindOrCreateContactInput,
  type FindOrCreateContactResult,
} from '@marketing-os/core';
import { runSerializable } from '@marketing-os/db';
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
        findOrCreateContact(tx, { ...person, source: 'ad_lead', ...extra }),
      ),
    'system',
  );
}

/** Contacts and duplicate flags, without what differs by design (IDs, source, tags, timeline). */
async function state(business: TestBusiness) {
  return as(business, async () => {
    const db = getContext().db;
    const contacts = await db.contact.findMany({ orderBy: { id: 'asc' } });
    const index = new Map(contacts.map((contact, i) => [contact.id, i]));
    const flags = await db.contactDuplicate.findMany({ orderBy: { id: 'asc' } });
    const events = await db.contactEvent.findMany({ where: { type: 'duplicate.flagged' } });
    return {
      contacts: contacts.map((c) => ({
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
