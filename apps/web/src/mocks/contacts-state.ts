/**
 * Mock contacts data (contracts shared/contacts.ts, D19): contacts, tags, custom fields, consent
 * history, duplicate flags and timeline events, per business, kept in the mock database.
 *
 * The rules the handlers rely on live here: phone normalising (India in the mocks), duplicate
 * flagging (same normalised phone or email; a dismissed pair stays dismissed for the values that
 * matched), and the response shapes (archived fields' values hidden, latest consent per channel).
 */
import type {
  ConsentRecord,
  Contact,
  ContactListItem,
  ContactTimelineEvent,
  CustomField,
  Duplicate,
} from '@marketing-os/contracts';
import type { MockActor } from './brain-state';
import { uuidv7, type MockDb } from './db';

export type MockContactRecord = {
  id: string;
  businessId: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  source: Contact['source'];
  leadStatus: Contact['leadStatus'];
  customerValue: Contact['customerValue'];
  /** Tag IDs. */
  tagIds: string[];
  customFields: Record<string, string | number>;
  consents: ConsentRecord[];
  createdBy: MockActor;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export type MockTag = { id: string; businessId: string; name: string; createdAt: string };

export type MockCustomField = CustomField & { businessId: string; archivedAt: string | null };

export type MockDuplicate = {
  id: string;
  businessId: string;
  contactIds: [string, string];
  matchedOn: Duplicate['matchedOn'];
  /** The values that matched (normalised), so a dismissed pair is not flagged again for them. */
  matchedValues: string[];
  status: Duplicate['status'];
  createdAt: string;
  dismissedAt: string | null;
  dismissedBy: MockActor | null;
};

export type MockTimelineEvent = ContactTimelineEvent & { businessId: string; contactId: string };

export type MockContactsData = {
  contacts: MockContactRecord[];
  tags: MockTag[];
  fields: MockCustomField[];
  duplicates: MockDuplicate[];
  timeline: MockTimelineEvent[];
};

type MockDbWithContacts = MockDb & { contactsData?: MockContactsData };

export const RESTORE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (ms: number = Date.now()) => new Date(ms).toISOString();

// ---- Normalising ---------------------------------------------------------------------------------

/** "098400 11111", "+91 98400-11111" or "9840011111" → "+919840011111"; null when not a phone. */
export function normaliseMockPhone(value: string): string | null {
  const compact = value.replace(/[\s().-]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact;
  const digits = compact.replace(/^0+/, '');
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

/** The calendar day of an instant in a timezone ("YYYY-MM-DD"). */
export function calendarDayIn(at: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(at));
}

// ---- Seed ------------------------------------------------------------------------------------------

const PEOPLE: readonly [string, string | null][] = [
  ['Ananya Krishnan', 'Chennai'],
  ['Rohit Menon', 'Chennai'],
  ['Divya Subramaniam', 'Chennai'],
  ['Karthik Raman', 'Chennai'],
  ['Lakshmi Narayanan', 'Chennai'],
  ['Vikram Iyer', 'Bengaluru'],
  ['Sneha Pillai', 'Chennai'],
  ['Arun Kumar', 'Chennai'],
  ['Meena Sundaram', null],
  ['Prakash Rao', 'Chennai'],
  ['Kavitha Balaji', 'Chennai'],
  ['Suresh Babu', 'Chennai'],
  ['Revathi Gopal', 'Chennai'],
  ['Naveen Shankar', 'Coimbatore'],
  ['Deepa Venkat', 'Chennai'],
  ['Harish Chandra', 'Chennai'],
  ['Pooja Reddy', 'Hyderabad'],
  ['Ganesh Murthy', 'Chennai'],
  ['Shalini Das', 'Chennai'],
  ['Ravi Teja', 'Chennai'],
  ['Nithya Prasad', 'Chennai'],
  ['Sanjay Varma', 'Chennai'],
];

function seed(db: MockDb): MockContactsData {
  const data: MockContactsData = {
    contacts: [],
    tags: [],
    fields: [],
    duplicates: [],
    timeline: [],
  };
  const you = db.users.find((user) => user.id === db.currentUserId);
  const person: MockActor = { type: 'user', userId: you?.id ?? null, name: you?.name ?? null };
  const start = Date.now() - 40 * DAY_MS;

  for (const business of db.businesses) {
    const tag = (name: string) => {
      const record = { id: uuidv7(start), businessId: business.id, name, createdAt: iso(start) };
      data.tags.push(record);
      return record.id;
    };
    const contact = (
      index: number,
      values: Partial<MockContactRecord> & Pick<MockContactRecord, 'name'>,
    ): MockContactRecord => {
      const at = start + index * DAY_MS + index * 60_000;
      const record: MockContactRecord = {
        id: uuidv7(at),
        businessId: business.id,
        phone: null,
        email: null,
        city: null,
        source: 'manual',
        leadStatus: 'new',
        customerValue: null,
        tagIds: [],
        customFields: {},
        consents: [],
        createdBy: person,
        createdAt: iso(at),
        updatedAt: iso(at),
        deletedAt: null,
        ...values,
      };
      data.contacts.push(record);
      data.timeline.push({
        id: uuidv7(at),
        businessId: business.id,
        contactId: record.id,
        type: 'contact.created',
        actor: person,
        reason: null,
        data: { source: record.source },
        occurredAt: record.createdAt,
      });
      return record;
    };

    if (business.name === 'Sunrise Dental') {
      const braces = tag('Braces');
      const implants = tag('Implants');
      const vip = tag('VIP');
      const morning = uuidv7(start);
      const evening = uuidv7(start + 1);
      data.fields.push(
        {
          id: uuidv7(start),
          businessId: business.id,
          label: 'Preferred time',
          type: 'single_choice',
          choices: [
            { id: morning, label: 'Morning' },
            { id: evening, label: 'Evening' },
          ],
          position: 0,
          createdAt: iso(start),
          updatedAt: iso(start),
          archivedAt: null,
        },
        {
          id: uuidv7(start + 2),
          businessId: business.id,
          label: 'Last visit',
          type: 'date',
          choices: [],
          position: 1,
          createdAt: iso(start),
          updatedAt: iso(start),
          archivedAt: null,
        },
      );
      const [preferred, lastVisit] = data.fields.slice(-2).map((field) => field.id);
      const sources: MockContactRecord['source'][] = ['manual', 'import', 'form', 'ad_lead'];
      const statuses: MockContactRecord['leadStatus'][] = ['new', 'contacted', 'new', 'lost'];
      PEOPLE.forEach(([name, city], index) => {
        const first = name.split(' ')[0]?.toLowerCase() ?? 'contact';
        const record = contact(index, {
          name,
          city,
          phone: `+9198400${String(10000 + index * 37).padStart(5, '0')}`,
          email: index % 3 === 0 ? `${first}@example.in` : null,
          source: sources[index % sources.length] ?? 'manual',
          leadStatus: statuses[index % statuses.length] ?? 'new',
          tagIds: index % 5 === 0 ? [braces] : index % 7 === 0 ? [implants, vip] : [],
          customFields:
            preferred && lastVisit && index % 4 === 0
              ? { [preferred]: index % 8 === 0 ? morning : evening, [lastVisit]: '2026-11-02' }
              : {},
        });
        if (index % 3 === 0) {
          record.consents.push({
            id: uuidv7(Date.parse(record.createdAt)),
            channel: 'whatsapp',
            status: 'granted',
            source: record.source === 'ad_lead' ? 'ad_lead' : 'form',
            wording: 'I agree to receive appointment reminders and offers on WhatsApp.',
            ipAddress: '203.0.113.24',
            recordedAt: record.createdAt,
            recordedBy: { type: 'system', userId: null, name: null },
          });
        }
      });
      // A customer, and a pair with the same phone (an open duplicate flag).
      const customer = data.contacts.find((c) => c.name === 'Karthik Raman');
      if (customer) {
        customer.leadStatus = 'customer';
        customer.customerValue = { amountMinor: 2500000, currency: business.currency };
      }
      const first = data.contacts.find((c) => c.name === 'Ananya Krishnan');
      if (first?.phone) {
        const twin = contact(PEOPLE.length, {
          name: 'Ananya K',
          phone: first.phone,
          source: 'ad_lead',
        });
        flagDuplicates(data, twin, { type: 'system', userId: null, name: null });
      }
    }
    if (business.name === 'Green Leaf Café') {
      tag('Regulars');
      contact(0, { name: 'Farah Khan', phone: '+919900011111', city: 'Bengaluru' });
      contact(1, { name: 'Joseph Mathew', email: 'joseph@example.in', city: 'Bengaluru' });
    }
    if (business.name === 'Metro Fitness') {
      contact(0, { name: 'Neha Joshi', phone: '+919822011111', city: 'Pune', source: 'form' });
    }
    if (business.name === 'Lotus Yoga Studio') {
      contact(0, { name: 'Isha Kapoor', phone: '+919811011111' });
    }
  }
  return data;
}

export function getMockContactsData(db: MockDb): MockContactsData {
  const withContacts = db as MockDbWithContacts;
  withContacts.contactsData ??= seed(db);
  return withContacts.contactsData;
}

// ---- Rules -------------------------------------------------------------------------------------------

export function addTimelineEvent(
  data: MockContactsData,
  contact: MockContactRecord,
  type: string,
  actor: MockActor,
  eventData: ContactTimelineEvent['data'],
): MockTimelineEvent {
  const event: MockTimelineEvent = {
    id: uuidv7(),
    businessId: contact.businessId,
    contactId: contact.id,
    type,
    actor,
    reason: null,
    data: eventData,
    occurredAt: iso(),
  };
  data.timeline.push(event);
  return event;
}

/**
 * Flags `contact` against every active contact with the same phone or email, unless that pair was
 * already flagged (open) or dismissed for the same values.
 */
export function flagDuplicates(
  data: MockContactsData,
  contact: MockContactRecord,
  actor: MockActor,
): void {
  for (const other of data.contacts) {
    if (other.id === contact.id || other.businessId !== contact.businessId || other.deletedAt) {
      continue;
    }
    const matchedOn: MockDuplicate['matchedOn'] = [];
    const values: string[] = [];
    if (contact.phone !== null && contact.phone === other.phone) {
      matchedOn.push('phone');
      values.push(contact.phone);
    }
    if (contact.email !== null && contact.email === other.email) {
      matchedOn.push('email');
      values.push(contact.email);
    }
    const [firstMatch] = matchedOn;
    if (firstMatch === undefined) continue;
    const pair = data.duplicates.find(
      (duplicate) =>
        duplicate.contactIds.includes(contact.id) && duplicate.contactIds.includes(other.id),
    );
    if (pair?.status === 'open') continue;
    if (pair && values.every((value) => pair.matchedValues.includes(value))) continue;
    const flag: MockDuplicate = {
      id: uuidv7(),
      businessId: contact.businessId,
      contactIds: [other.id, contact.id],
      matchedOn: [firstMatch, ...matchedOn.slice(1)],
      matchedValues: values,
      status: 'open',
      createdAt: iso(),
      dismissedAt: null,
      dismissedBy: null,
    };
    data.duplicates.push(flag);
    for (const [one, two] of [
      [contact, other],
      [other, contact],
    ] as const) {
      addTimelineEvent(data, one, 'duplicate.flagged', actor, {
        duplicateId: flag.id,
        otherContactId: two.id,
        matchedOn: flag.matchedOn,
      });
    }
  }
}

export function activeFields(data: MockContactsData, businessId: string): MockCustomField[] {
  return data.fields
    .filter((field) => field.businessId === businessId && field.archivedAt === null)
    .sort((a, b) => a.position - b.position);
}

export function toCustomField(field: MockCustomField): CustomField {
  const { businessId: _b, archivedAt: _a, ...rest } = field;
  return rest;
}

function tagNames(data: MockContactsData, contact: MockContactRecord): string[] {
  return contact.tagIds
    .flatMap((id) => data.tags.find((tag) => tag.id === id)?.name ?? [])
    .sort((a, b) => a.localeCompare(b));
}

function hasOpenDuplicate(data: MockContactsData, contact: MockContactRecord): boolean {
  return data.duplicates.some(
    (duplicate) =>
      duplicate.status === 'open' &&
      duplicate.contactIds.includes(contact.id) &&
      duplicate.contactIds.every(
        (id) => !data.contacts.find((entry) => entry.id === id)?.deletedAt,
      ),
  );
}

export function toListItem(data: MockContactsData, contact: MockContactRecord): ContactListItem {
  return {
    id: contact.id,
    name: contact.name,
    phone: contact.phone,
    email: contact.email,
    city: contact.city,
    source: contact.source,
    leadStatus: contact.leadStatus,
    customerValue: contact.customerValue,
    tags: tagNames(data, contact),
    hasOpenDuplicate: hasOpenDuplicate(data, contact),
    createdAt: contact.createdAt,
    updatedAt: contact.updatedAt,
  };
}

function latestConsent(
  contact: MockContactRecord,
  channel: ConsentRecord['channel'],
): ConsentRecord | null {
  return (
    contact.consents
      .filter((record) => record.channel === channel)
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))[0] ?? null
  );
}

export function toContact(data: MockContactsData, contact: MockContactRecord): Contact {
  const active = new Set(activeFields(data, contact.businessId).map((field) => field.id));
  return {
    ...toListItem(data, contact),
    customFields: Object.fromEntries(
      Object.entries(contact.customFields).filter(([id]) => active.has(id)),
    ),
    consent: {
      whatsapp: latestConsent(contact, 'whatsapp'),
      email: latestConsent(contact, 'email'),
    },
    createdBy: contact.createdBy,
  };
}

export function toDuplicate(data: MockContactsData, duplicate: MockDuplicate): Duplicate {
  const [first, second] = duplicate.contactIds.map((id) => {
    const contact = data.contacts.find((entry) => entry.id === id);
    if (contact === undefined) throw new Error(`Duplicate ${duplicate.id} lost a contact`);
    return toListItem(data, contact);
  });
  if (first === undefined || second === undefined) throw new Error('A pair needs two contacts');
  return {
    id: duplicate.id,
    contacts: [first, second],
    matchedOn: duplicate.matchedOn,
    status: duplicate.status,
    createdAt: duplicate.createdAt,
    dismissedAt: duplicate.dismissedAt,
    dismissedBy: duplicate.dismissedBy,
  };
}

export function toTimelineEvent(event: MockTimelineEvent): ContactTimelineEvent {
  const { businessId: _b, contactId: _c, ...rest } = event;
  return rest;
}

/** A page of `items` (already in order) after the item with ID `cursor`. */
export function pageOf<T extends { id: string }>(
  items: readonly T[],
  cursor: string | undefined,
  limit: number,
): { page: T[]; nextCursor: string | null } {
  const start = cursor === undefined ? 0 : items.findIndex((item) => item.id === cursor) + 1;
  const page = items.slice(start, start + limit);
  const last = page.at(-1);
  return {
    page,
    nextCursor: start + limit < items.length && last !== undefined ? last.id : null,
  };
}
