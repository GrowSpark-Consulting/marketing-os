import { setupServer } from 'msw/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEndpoints } from '@/lib/api/endpoints';
import { ApiRequestError, validationIssues } from '@/lib/api/errors';
import { accountHandlers } from './accounts';
import { contactHandlers } from './contacts';
import { resetMockDb, type MockDb } from './db';

const server = setupServer(...accountHandlers, ...contactHandlers);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterAll(() => {
  server.close();
});

let db: MockDb;
beforeEach(() => {
  db = resetMockDb();
});

const api = createEndpoints(() => Promise.resolve('mock-token'));
let keyCount = 0;
const key = () => `contacts-key-${String((keyCount += 1))}`;

function businessNamed(name: string): string {
  const business = db.businesses.find((b) => b.name === name);
  if (!business) throw new Error(`No seeded business ${name}`);
  return business.id;
}

/** Acts as another seeded user (by email) from now on. */
function signInAs(email: string): void {
  const user = db.users.find((u) => u.email === email);
  if (!user) throw new Error(`No seeded user ${email}`);
  db.currentUserId = user.id;
}

async function failure(promise: Promise<unknown>): Promise<ApiRequestError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof ApiRequestError)) throw new Error('Expected the request to fail');
  return error;
}

describe('mock contacts API', () => {
  it('lists newest first with cursor pages; other businesses are 404', async () => {
    const id = businessNamed('Sunrise Dental');
    const first = await api.listContacts(id, { limit: 10 });
    expect(first.data).toHaveLength(10);
    expect(first.nextCursor).not.toBeNull();
    expect(first.data[0]?.name).toBe('Ananya K'); // the newest
    const second = await api.listContacts(id, { limit: 10, cursor: first.nextCursor ?? '' });
    expect(second.data[0]?.id).not.toBe(first.data[0]?.id);

    const other = await failure(api.listContacts(businessNamed('Lotus Yoga Studio')));
    expect(other.status).toBe(404);
    // A Viewer reads.
    const viewer = await api.listContacts(businessNamed('Metro Fitness'));
    expect(viewer.data).toHaveLength(1);
  });

  it('filters by search, tag ID, source, lead status, city and created days', async () => {
    const id = businessNamed('Sunrise Dental');
    const byPhone = await api.listContacts(id, { q: '98400 10000' });
    expect(byPhone.data.map((c) => c.name)).toEqual(['Ananya K', 'Ananya Krishnan']);

    const tags = await api.listContactTags(id);
    const braces = tags.data.find((tag) => tag.name === 'Braces');
    expect(braces?.contactCount).toBeGreaterThan(0);
    const tagged = await api.listContacts(id, { tag: [braces?.id ?? ''], limit: 100 });
    expect(tagged.data.every((c) => c.tags.includes('Braces'))).toBe(true);

    const leads = await api.listContacts(id, {
      leadStatus: ['new', 'contacted'],
      source: ['form'],
      limit: 100,
    });
    expect(leads.data.every((c) => c.source === 'form' && c.leadStatus !== 'lost')).toBe(true);

    const city = await api.listContacts(id, { city: 'bengaluru' });
    expect(city.data.map((c) => c.name)).toEqual(['Vikram Iyer']);

    const none = await api.listContacts(id, { createdFrom: '2000-01-01', createdTo: '2000-01-02' });
    expect(none.data).toEqual([]);
    const reversed = await failure(
      api.listContacts(id, { createdFrom: '2026-12-02', createdTo: '2026-12-01' }),
    );
    expect(reversed.status).toBe(400);
  });

  it('creates a contact with a normalised phone and flags a duplicate', async () => {
    const id = businessNamed('Sunrise Dental');
    const created = await api.createContact(
      id,
      { name: 'Rohit M', phone: '098400 10037', tags: ['braces', 'New patient'] },
      key(),
    );
    expect(created.phone).toBe('+919840010037');
    // An existing tag is matched case-insensitively; a new one is created.
    expect(created.tags).toEqual(['Braces', 'New patient']);
    expect(created.hasOpenDuplicate).toBe(true);
    expect(created.consent).toEqual({ whatsapp: null, email: null });

    const count = await api.getDuplicateCount(id);
    expect(count.open).toBe(2);

    const badPhone = await failure(api.createContact(id, { phone: '12345' }, key()));
    expect(validationIssues(badPhone)[0]).toMatchObject({ path: 'phone', code: 'invalid_phone' });
    const nothing = await failure(api.createContact(id, { name: 'No way to reach' }, key()));
    expect(validationIssues(nothing)[0]?.path).toBe('phone');

    signInAs('meera@example.com'); // Viewer
    const viewer = await failure(api.createContact(id, { phone: '9840099999' }, key()));
    expect(viewer.status).toBe(403);
  });

  it('edits details and tags, and writes the timeline', async () => {
    const id = businessNamed('Sunrise Dental');
    const [contact] = (await api.listContacts(id, { q: 'Rohit' })).data;
    const contactId = contact?.id ?? '';
    const edited = await api.updateContact(id, contactId, {
      city: 'Madurai',
      tags: ['VIP'],
    });
    expect(edited).toMatchObject({ city: 'Madurai', tags: ['VIP'] });

    const timeline = await api.getContactTimeline(id, contactId);
    const types = timeline.data.map((event) => event.type);
    expect(types).toContain('contact.updated');
    expect(types).toContain('tag.added');
    expect(timeline.data.at(-1)?.type).toBe('contact.created'); // newest first

    const cleared = await failure(api.updateContact(id, contactId, { phone: null }));
    expect(validationIssues(cleared)[0]?.path).toBe('phone'); // no email to fall back on
  });

  it('sets the lead status with a customer value in the business currency', async () => {
    const id = businessNamed('Sunrise Dental');
    const [contact] = (await api.listContacts(id, { q: 'Divya' })).data;
    const contactId = contact?.id ?? '';
    const customer = await api.setLeadStatus(id, contactId, {
      status: 'customer',
      customerValue: { amountMinor: 150000, currency: 'INR' },
    });
    expect(customer.customerValue).toEqual({ amountMinor: 150000, currency: 'INR' });
    const lost = await api.setLeadStatus(id, contactId, { status: 'lost' });
    expect(lost.customerValue).toBeNull();

    const noValue = await failure(api.setLeadStatus(id, contactId, { status: 'customer' }));
    expect(noValue.status).toBe(400);
    const dollars = await failure(
      api.setLeadStatus(id, contactId, {
        status: 'customer',
        customerValue: { amountMinor: 100, currency: 'USD' },
      }),
    );
    expect(dollars.status).toBe(400);
  });

  it('records consent and notes', async () => {
    const id = businessNamed('Sunrise Dental');
    const [contact] = (await api.listContacts(id, { q: 'Rohit' })).data;
    const contactId = contact?.id ?? '';
    const record = await api.recordContactConsent(
      id,
      contactId,
      { channel: 'email', status: 'granted', wording: 'Agreed on a call, 18 Dec' },
      key(),
    );
    expect(record).toMatchObject({ source: 'manual', status: 'granted' });
    const updated = await api.getContact(id, contactId);
    expect(updated.consent.email?.id).toBe(record.id);
    const history = await api.getContactConsents(id, contactId, { channel: 'email' });
    expect(history.data).toHaveLength(1);

    const short = await failure(
      api.recordContactConsent(
        id,
        contactId,
        { channel: 'email', status: 'granted', wording: 'ok' },
        key(),
      ),
    );
    expect(short.status).toBe(400);

    const note = await api.addContactNote(id, contactId, 'Prefers evening calls.', key());
    expect(note).toMatchObject({ type: 'note.added', data: { text: 'Prefers evening calls.' } });
  });

  it('soft deletes with contacts.delete and restores within 30 days', async () => {
    const id = businessNamed('Sunrise Dental');
    const [contact] = (await api.listContacts(id, { q: 'Rohit' })).data;
    const contactId = contact?.id ?? '';

    signInAs('arjun@example.com'); // Editor: may edit, may not delete
    expect((await failure(api.deleteContact(id, contactId))).status).toBe(403);

    signInAs('priya@example.com'); // Admin
    await api.deleteContact(id, contactId);
    expect((await failure(api.getContact(id, contactId))).status).toBe(404);
    const restored = await api.restoreContact(id, contactId, key());
    expect(restored.id).toBe(contactId);
    expect((await api.getContact(id, contactId)).id).toBe(contactId);
  });

  it('manages custom fields: limits, names, choices in use and archiving', async () => {
    const id = businessNamed('Sunrise Dental');
    const fields = await api.listCustomFields(id);
    const preferred = fields.data.find((field) => field.label === 'Preferred time');
    expect(preferred?.choices.map((c) => c.label)).toEqual(['Morning', 'Evening']);

    const created = await api.createCustomField(id, { label: 'Insurance', type: 'text' });
    expect(created.position).toBe(2);
    const taken = await failure(api.createCustomField(id, { label: 'insurance', type: 'text' }));
    expect(taken.details).toMatchObject({ reason: 'custom_field_name_taken' });

    const removing = await failure(
      api.updateCustomField(id, preferred?.id ?? '', { choices: [{ label: 'Afternoon' }] }),
    );
    expect(removing.details).toMatchObject({ reason: 'choice_in_use' });

    // Values of an archived field are hidden.
    const [withValue] = (await api.listContacts(id, { q: 'Ananya Krishnan' })).data;
    expect(Object.keys((await api.getContact(id, withValue?.id ?? '')).customFields)).toContain(
      preferred?.id,
    );
    await api.deleteCustomField(id, preferred?.id ?? '');
    const after = await api.getContact(id, withValue?.id ?? '');
    expect(Object.keys(after.customFields)).not.toContain(preferred?.id);

    signInAs('arjun@example.com'); // Editor
    const editor = await failure(api.createCustomField(id, { label: 'Allergies', type: 'text' }));
    expect(editor.status).toBe(403);
  });

  it('lists duplicates and dismisses one', async () => {
    const id = businessNamed('Sunrise Dental');
    const open = await api.listDuplicates(id);
    expect(open.data).toHaveLength(1);
    expect(open.data[0]?.matchedOn).toEqual(['phone']);
    const dismissed = await api.dismissDuplicate(id, open.data[0]?.id ?? '', key());
    expect(dismissed.status).toBe('dismissed');
    expect((await api.getDuplicateCount(id)).open).toBe(0);
    expect((await api.listDuplicates(id, { status: 'dismissed' })).data).toHaveLength(1);
    // Editing a dismissed pair's contact on the same value does not flag it again.
    const twin = open.data[0]?.contacts[1];
    await api.updateContact(id, twin?.id ?? '', { phone: twin?.phone ?? null });
    expect((await api.getDuplicateCount(id)).open).toBe(0);
  });
});
