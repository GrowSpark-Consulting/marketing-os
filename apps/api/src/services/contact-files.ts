/**
 * The two files about one person (D37; contracts shared/contact-rights.ts): everything we hold about them ("export my
 * data"), and the proof of their consent. Everything is read in pages and nothing is left out silently.
 *
 * A new module that stores something about a contact adds its section to `contactDataFile`, and names it in the table's
 * line of `business-data` in the db package (`person`): the tests of both fail while one is missing.
 */
import { currencyDigits } from '@marketing-os/ai';
import { touchUtmSchema } from '@marketing-os/contracts';
import {
  businessFacts,
  choicesOf,
  CsvBuilder,
  getContext,
  localDateTime,
  majorUnits,
  storedValues,
  tagsOf,
} from '@marketing-os/core';
import type { Contact, ContactConsent } from '@marketing-os/db';
import { memberNames } from '../routes/activity.js';

const PAGE = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every row, oldest first, a page at a time. */
async function* pages<T extends { id: string }>(
  read: (page: { where: { id?: { gt: string } }; take: number }) => Promise<T[]>,
): AsyncGenerator<T> {
  let after: string | undefined;
  for (;;) {
    const rows = await read({
      where: after === undefined ? {} : { id: { gt: after } },
      take: PAGE,
    });
    yield* rows;
    after = rows.at(-1)?.id;
    if (rows.length < PAGE) return;
  }
}

const CHANNELS: Record<string, string> = { whatsapp: 'WhatsApp', email: 'Email', sms: 'SMS' };
const SOURCES: Record<string, string> = {
  form: 'Website form',
  website_form: 'Website form',
  import: 'Import',
  ad_lead: 'Facebook lead ad',
  meta_lead_ad: 'Facebook lead ad',
  manual: 'Added by the team',
  whatsapp: 'WhatsApp',
  email: 'Email',
};
const ACTORS = { user: 'Team member', ai: 'Assistant', system: 'System' } as const;

/** `customerValue` → `Customer value`, `lead_status.changed` → `Lead status changed`. */
const words = (name: string): string => {
  const text = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[._]+/g, ' ');
  return (text.charAt(0).toUpperCase() + text.slice(1).toLowerCase()).trim();
};

const moneyText = (minor: bigint, currency: string): string =>
  `${majorUnits(minor, currencyDigits(currency) ?? 2)} ${currency}`;

const join = (parts: Record<string, string | null | undefined>): string =>
  Object.entries(parts)
    .flatMap(([label, value]) =>
      value === null || value === undefined || value === '' ? [] : [`${label}: ${value}`],
    )
    .join('; ');

/**
 * The facts of a timeline entry as text. IDs say nothing to the person and may name somebody else (the other contact of a
 * duplicate flag), so they are left out, except the custom fields and choices, which have names.
 */
function factsText(value: unknown, names: ReadonlyMap<string, string>): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return names.get(value) ?? (UUID.test(value) ? '' : value);
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) {
    return value
      .map((item) => factsText(item, names))
      .filter((text) => text !== '')
      .join(', ');
  }
  if (typeof value !== 'object') return '';
  const facts = value as Record<string, unknown>;
  if (typeof facts.question === 'string' && 'answer' in facts) {
    return `${facts.question}: ${factsText(facts.answer, names)}`;
  }
  if (typeof facts.amountMinor === 'number' && typeof facts.currency === 'string') {
    return moneyText(BigInt(facts.amountMinor), facts.currency);
  }
  if ('from' in facts && 'to' in facts && Object.keys(facts).length === 2) {
    return `"${factsText(facts.from, names)}" to "${factsText(facts.to, names)}"`;
  }
  return Object.entries(facts)
    .flatMap(([key, item]) => {
      // The touch has a section of its own; a file name is the team's own.
      if (key === 'touch' || key === 'fileName' || /Ids?$/.test(key)) return [];
      if (UUID.test(key) && !names.has(key)) return [];
      const text = factsText(item, names);
      return text === '' ? [] : [`${names.get(key) ?? words(key)}: ${text}`];
    })
    .join('; ');
}

const consentsOf = (contactId: string) =>
  pages<ContactConsent>(({ where, take }) =>
    getContext().db.contactConsent.findMany({
      where: { contactId, ...where },
      orderBy: { id: 'asc' },
      take,
    }),
  );

/** "Export my data": the sections and columns of contracts shared/contact-rights.ts. */
export async function contactDataFile(contact: Contact): Promise<Uint8Array> {
  const { db } = getContext();
  const contactId = contact.id;
  const [facts, tags, fields] = await Promise.all([
    businessFacts(db),
    tagsOf(db, [contactId]),
    db.contactCustomField.findMany({ orderBy: [{ position: 'asc' }, { id: 'asc' }] }),
  ]);
  const names = new Map<string, string>();
  for (const field of fields) {
    names.set(field.id, field.label);
    for (const choice of choicesOf(field)) names.set(choice.id, choice.label);
  }
  const when = (date: Date) => localDateTime(date, facts.timezone);
  const csv = new CsvBuilder().row(['Section', `Date (${facts.timezone})`, 'What', 'Details']);
  const add = (section: string, date: Date | null, what: string, details: string) =>
    csv.row([section, date === null ? '' : when(date), what, details]);

  const field = (what: string, value: string | null | undefined) => {
    if (value !== null && value !== undefined && value !== '') add('Contact', null, what, value);
  };
  field('Name', contact.name);
  field('Phone', contact.phone);
  field('Email', contact.email);
  field('City', contact.city);
  field('Source', SOURCES[contact.source] ?? words(contact.source));
  field('Lead status', words(contact.leadStatus));
  if (contact.customerValueMinor !== null) {
    field(
      'Customer value',
      moneyText(contact.customerValueMinor, contact.customerValueCurrency ?? facts.currency),
    );
  }
  if (contact.customerSince !== null) field('Customer since', when(contact.customerSince));
  field('Tags', (tags.get(contactId) ?? []).join(', '));
  // Also fields the business has archived: their values are still stored.
  const values = storedValues(contact);
  for (const { id, label } of fields) {
    const value = values[id];
    if (value !== undefined) field(label, names.get(String(value)) ?? String(value));
  }
  field('Added', when(contact.createdAt));
  field('Last changed', when(contact.updatedAt));

  for await (const row of consentsOf(contactId)) {
    add(
      'Consent',
      row.recordedAt,
      `${CHANNELS[row.channel] ?? row.channel}: ${row.status}`,
      join({
        Source: SOURCES[row.source] ?? row.source,
        Wording: row.wording,
        'IP address': row.ipAddress,
        Page: row.pagePath,
        Browser: row.userAgent,
      }),
    );
  }

  const touches = pages(({ where, take }) =>
    db.contactTouch.findMany({
      where: { contactId, ...where },
      include: { campaign: { select: { name: true } }, ad: { select: { name: true } } },
      orderBy: { id: 'asc' },
      take,
    }),
  );
  for await (const row of touches) {
    const utm = touchUtmSchema.safeParse(row.utm);
    add(
      'How they reached us',
      row.occurredAt,
      SOURCES[row.source] ?? words(row.source),
      join({
        Campaign: row.campaign?.name,
        Ad: row.ad?.name,
        ...(utm.success
          ? Object.fromEntries(Object.entries(utm.data).map(([key, tag]) => [`utm_${key}`, tag]))
          : {}),
      }),
    );
  }

  const consentGiven = (row: { consentWhatsapp: boolean; consentEmail: boolean }) =>
    [row.consentWhatsapp ? 'WhatsApp' : '', row.consentEmail ? 'Email' : '']
      .filter((channel) => channel !== '')
      .join(', ');
  const adLeads = pages(({ where, take }) =>
    db.metaLead.findMany({
      where: { contactId, ...where },
      include: { form: { select: { name: true } } },
      orderBy: { id: 'asc' },
      take,
    }),
  );
  for await (const row of adLeads) {
    add(
      'Leads',
      row.submittedAt,
      'Facebook lead form',
      join({ Form: row.form?.name, 'Agreed to messages on': consentGiven(row) }),
    );
  }
  const websiteLeads = pages(({ where, take }) =>
    db.websiteLead.findMany({ where: { contactId, ...where }, orderBy: { id: 'asc' }, take }),
  );
  for await (const row of websiteLeads) {
    add(
      'Leads',
      row.submittedAt,
      'Website form',
      join({ Page: row.pagePath, 'Agreed to messages on': consentGiven(row) }),
    );
  }

  // The answers given in forms are here, with the entry of their lead.
  const events = pages(({ where, take }) =>
    db.contactEvent.findMany({ where: { contactId, ...where }, orderBy: { id: 'asc' }, take }),
  );
  for await (const row of events) {
    add(
      'Timeline',
      row.occurredAt,
      words(row.type),
      join({ By: ACTORS[row.actorType], Reason: row.reason }) +
        [factsText(row.data, names)].map((text) => (text === '' ? '' : `; ${text}`)).join(''),
    );
  }
  return csv.toBytes();
}

/** The consent proof: every record with its exact wording, oldest first. */
export async function consentProofFile(contact: Contact): Promise<Uint8Array> {
  const { timezone } = await businessFacts(getContext().db);
  const rows: ContactConsent[] = [];
  for await (const row of consentsOf(contact.id)) rows.push(row);
  const names = await memberNames([
    ...new Set(
      rows.flatMap((row) => (row.recordedByUserId === null ? [] : [row.recordedByUserId])),
    ),
  ]);
  const csv = new CsvBuilder().row([
    'Name',
    'Phone',
    'Email',
    'Channel',
    'Status',
    `Time (${timezone})`,
    'Time (UTC)',
    'Source',
    'Exact wording',
    'IP address',
    'Page',
    'Browser',
    'Recorded by',
    'Record ID',
  ]);
  for (const row of rows) {
    csv.row([
      contact.name ?? '',
      contact.phone ?? '',
      contact.email ?? '',
      CHANNELS[row.channel] ?? row.channel,
      row.status,
      localDateTime(row.recordedAt, timezone),
      row.recordedAt.toISOString(),
      SOURCES[row.source] ?? row.source,
      row.wording ?? '',
      row.ipAddress ?? '',
      row.pagePath ?? '',
      row.userAgent ?? '',
      (row.recordedByUserId === null ? undefined : names.get(row.recordedByUserId)) ??
        ACTORS[row.recordedByType],
      row.id,
    ]);
  }
  return csv.toBytes();
}
