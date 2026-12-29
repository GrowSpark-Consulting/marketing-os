/**
 * contacts.fromChannel and the reconciliation of every source (D34), against the real PostgreSQL: one person who comes
 * in several ways is one contact, with one touch per time and the same shape of touch everywhere.
 */
import { randomUUID } from 'node:crypto';
import { contactTouchSchema, type ChannelContact } from '@marketing-os/contracts';
import { ContextError, getContext } from '@marketing-os/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChannelContactOptions } from './channel-contacts.js';
import { contactConsent } from './consent.js';
import { contacts } from './contacts-service.js';
import { activityOf, asSystemTest, createTestBusiness, testDatabase } from './test/support.js';

const database = testDatabase();
let mine: string;
let theirs: string;
beforeAll(async () => {
  mine = (await createTestBusiness(database, 'channel')).businessId;
  theirs = (await createTestBusiness(database, 'channel-other')).businessId;
});
afterAll(() => database.close());

const db = <T>(work: (db: ReturnType<typeof getContext>['db']) => Promise<T>, id = mine) =>
  asSystemTest(database, id, () => work(getContext().db));
const send = (input: ChannelContact, options?: ChannelContactOptions, id = mine) =>
  asSystemTest(database, id, () => contacts.fromChannel(getContext(), input, options));

let n = 0;
const person = () => {
  n += 1;
  return { phone: `+9198410${String(10_000 + n)}`, email: `channel${String(n)}@example.com` };
};
const whatsapp = (phone: string, more: Partial<ChannelContact> = {}): ChannelContact => ({
  channel: 'whatsapp',
  identifiers: { phone },
  source: 'whatsapp',
  touch: { ref: `conversation:${randomUUID()}`, occurredAt: '2026-12-20T10:00:00.000Z' },
  ...more,
});
const contactOf = (id: string | null) =>
  db((d) =>
    d.contact.findFirstOrThrow({
      where: { id: id ?? '' },
      include: { firstTouch: true, lastTouch: true, touches: { orderBy: { occurredAt: 'asc' } } },
    }),
  );
const events = (id: string | null) =>
  db((d) => d.contactEvent.findMany({ where: { contactId: id ?? '' }, orderBy: { id: 'asc' } }));
const website = (phone: string, email: string) =>
  asSystemTest(database, mine, () =>
    contacts.fromWebsiteForm(getContext(), {
      submissionId: randomUUID(),
      siteId: randomUUID(),
      formId: randomUUID(),
      formName: 'Contact',
      pagePath: '/contact',
      fields: [
        { label: 'Phone', value: phone, contactField: 'phone' },
        { label: 'Email', value: email, contactField: 'email' },
      ],
      consents: [],
      utm: { source: 'google', campaign: 'winter' },
      ip: null,
      userAgent: null,
    }),
  );

describe('contacts.fromChannel', () => {
  it('creates a contact with its touch, timeline and a log without personal data', async () => {
    const { phone } = person();
    const result = await send(whatsapp(phone.slice(1), { name: ' Meena  K ' }));
    expect(result).toMatchObject({ outcome: 'created', repeated: false, previousLeadStatus: null });
    const contact = await contactOf(result.contactId);
    expect(contact).toMatchObject({
      name: 'Meena K',
      phone,
      source: 'whatsapp',
      leadStatus: 'new',
      firstTouchId: result.touchId,
      lastTouchId: result.touchId,
    });
    const [created, received] = await events(result.contactId);
    expect(created?.type).toBe('contact.created');
    expect(received?.type).toBe('channel.received');
    const data = received?.data as { touch: unknown };
    expect(contactTouchSchema.parse(data.touch)).toMatchObject({
      id: result.touchId,
      source: 'whatsapp',
      occurredAt: '2026-12-20T10:00:00.000Z',
    });
    const log = JSON.stringify(await activityOf(database, mine));
    expect(log).toContain('contact.channel_received');
    expect(log).not.toContain('Meena');
    expect(log).not.toContain(phone.slice(1));
  });

  it('a message is not consent; only what the person agreed to is, with its wording', async () => {
    const { phone } = person();
    const plain = await send(whatsapp(phone));
    const eligible = () =>
      asSystemTest(database, mine, () =>
        contactConsent.filterEligible([plain.contactId ?? ''], 'whatsapp'),
      );
    expect((await eligible()).excluded).toEqual([
      { contactId: plain.contactId, reason: 'no_consent' },
    ]);
    await send(whatsapp(phone, { consents: [{ channel: 'whatsapp', wording: 'YES to offers' }] }));
    expect((await eligible()).allowed).toEqual([plain.contactId]);
    const proof = await db((d) =>
      d.contactConsent.findMany({ where: { contactId: plain.contactId ?? '' } }),
    );
    expect(proof).toEqual([
      expect.objectContaining({ wording: 'YES to offers', source: 'whatsapp', status: 'granted' }),
    ]);
  });

  it('reads a WhatsApp number as an international one, never as a local one', async () => {
    // Singapore 9123 4567; the same digits are a valid Indian mobile number.
    const result = await send(whatsapp('6591234567'));
    expect((await contactOf(result.contactId)).phone).toBe('+6591234567');
  });

  it('the same ref again writes nothing, also at the same moment', async () => {
    const { phone } = person();
    const input = whatsapp(phone);
    let hooks = 0;
    const inTransaction = () => {
      hooks += 1;
      return Promise.resolve();
    };
    const both = await Promise.all([
      send(input, { inTransaction }),
      send(input, { inTransaction }),
    ]);
    expect(both.map((r) => r.repeated).sort()).toEqual([false, true]);
    expect(both[0].contactId).toBe(both[1].contactId);
    expect(await events(both[0].contactId)).toHaveLength(2);
    expect(hooks).toBeGreaterThanOrEqual(1);
  });

  it('nothing usable: no contact; the caller’s failure undoes all of it', async () => {
    expect(await send(whatsapp('12'))).toMatchObject({ outcome: 'no_contact', contactId: null });
    const { phone } = person();
    const failing = send(whatsapp(phone), {
      inTransaction: () => Promise.reject(new Error('no')),
    });
    await expect(failing).rejects.toThrow('no');
    expect(await db((d) => d.contact.count({ where: { phone } }))).toBe(0);
  });

  it('refuses unknown fields, another source than the channel, and another request’s context', async () => {
    const { phone } = person();
    const bad = { ...whatsapp(phone), businessId: theirs } as ChannelContact;
    await expect(send(bad)).rejects.toThrow();
    await expect(send(whatsapp(phone, { source: 'email' }))).rejects.toThrow();
    const other = await asSystemTest(database, theirs, () => Promise.resolve(getContext()));
    await expect(
      asSystemTest(database, mine, () => contacts.fromChannel(other, whatsapp(phone))),
    ).rejects.toThrow(ContextError);
  });

  it('never finds another business’s person or ad', async () => {
    const { phone } = person();
    const a = await send(whatsapp(phone));
    const b = await send(whatsapp(phone), undefined, theirs);
    expect(b.outcome).toBe('created');
    expect(b.contactId).not.toBe(a.contactId);
  });
});

describe('one person, every source', () => {
  it('website, WhatsApp, email and by hand end up as one contact with one touch each', async () => {
    const { phone, email } = person();
    const form = await website(phone, email);
    const results = [
      await send(whatsapp(phone.slice(1))),
      await send({
        channel: 'email',
        identifiers: { email: email.toUpperCase() },
        source: 'email',
        touch: { ref: 'thread:1', occurredAt: '2026-12-21T10:00:00.000Z' },
      }),
      await send({
        channel: 'manual',
        identifiers: { phone: phone.slice(3) },
        source: 'manual',
        touch: { ref: 'typed:1', occurredAt: '2026-12-01T10:00:00.000Z' },
      }),
    ];
    for (const result of results) {
      expect(result).toMatchObject({
        outcome: 'matched',
        contactId: form.contactId,
        duplicateFlagged: false,
      });
    }
    const contact = await contactOf(form.contactId);
    expect(contact.touches.map((t) => t.source)).toEqual([
      'manual',
      'whatsapp',
      'email',
      'website_form',
    ]);
    // By when it happened, not by when it was stored.
    expect(contact.firstTouch?.source).toBe('manual');
    expect(contact.lastTouch?.source).toBe('website_form');
    expect(contact.lastTouch?.utm).toEqual({ source: 'google', campaign: 'winter' });
    const touches = (await events(form.contactId)).flatMap((event) => {
      const { touch } = event.data as { touch?: unknown };
      return touch === undefined ? [] : [contactTouchSchema.parse(touch)];
    });
    expect(touches).toHaveLength(4);
  });

  it('a phone of one contact and an email of another flags the pair, whatever the source', async () => {
    for (const via of ['website', 'channel'] as const) {
      const { phone, email } = person();
      const a = await send(whatsapp(phone, { identifiers: { phone, email: `own-${email}` } }));
      const b = await send({
        channel: 'email',
        identifiers: { email },
        source: 'email',
        touch: { ref: `thread:${via}`, occurredAt: '2026-12-21T10:00:00.000Z' },
      });
      const result =
        via === 'website'
          ? await website(phone, email)
          : await send(whatsapp(phone, { identifiers: { phone, email } }));
      expect(result, via).toMatchObject({ contactId: a.contactId, duplicateFlagged: true });
      const flags = await db((d) =>
        d.contactDuplicate.findMany({
          where: { OR: [{ contactAId: b.contactId ?? '' }, { contactBId: b.contactId ?? '' }] },
        }),
      );
      expect(flags, via).toEqual([
        expect.objectContaining({ matchedEmail: email, status: 'open' }),
      ]);
    }
  });

  it('someone lost who writes again is New, and the touches of a sale stay what they were', async () => {
    const { phone } = person();
    const first = await send(whatsapp(phone));
    const id = first.contactId ?? '';
    await db((d) => d.contact.update({ where: { id }, data: { leadStatus: 'lost' } }));
    const later = { ref: randomUUID(), occurredAt: '2026-12-22T10:00:00.000Z' };
    const back = await send(whatsapp(phone, { touch: later }));
    expect(back.previousLeadStatus).toBe('lost');
    const contact = await contactOf(id);
    expect(contact.leadStatus).toBe('new');
    expect([contact.firstTouchId, contact.lastTouchId]).toEqual([first.touchId, back.touchId]);
  });
});
