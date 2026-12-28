/** contacts.fromWebsiteForm (D33) against the real PostgreSQL: what a form on a website makes of a visitor. */
import { randomUUID } from 'node:crypto';
import { leadReceivedEventSchema, type WebsiteFormSubmission } from '@marketing-os/contracts';
import { ContextError, getContext } from '@marketing-os/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activityOf, asSystemTest, createTestBusiness, testDatabase } from './test/support.js';
import { contacts } from './contacts-service.js';
import { type WebsiteFormOptions } from './website-leads.js';

const database = testDatabase();
let mine: string;
let theirs: string;
beforeAll(async () => {
  mine = (await createTestBusiness(database, 'form')).businessId;
  theirs = (await createTestBusiness(database, 'form-other')).businessId;
});
afterAll(() => database.close());

const siteId = randomUUID();
const formId = randomUUID();
const within = <T>(businessId: string, work: () => Promise<T>) =>
  asSystemTest(database, businessId, work);
const db = <T>(work: (db: ReturnType<typeof getContext>['db']) => Promise<T>, id = mine) =>
  within(id, () => work(getContext().db));

let n = 0;
/** A new person each time. */
const person = () => {
  n += 1;
  return { phone: `+9198400${String(10_000 + n)}`, email: `visitor${String(n)}@example.com` };
};
type Person = Partial<Record<'name' | 'phone' | 'email' | 'city', string>>;
const form = (who: Person, more: Partial<WebsiteFormSubmission> = {}): WebsiteFormSubmission => ({
  submissionId: randomUUID(),
  siteId,
  formId,
  formName: 'Book a check-up',
  pagePath: '/offers/check-up',
  fields: [
    ...(['name', 'phone', 'email', 'city'] as const).flatMap((field) =>
      who[field] === undefined
        ? []
        : [{ label: `Your ${field}`, value: who[field], contactField: field }],
    ),
    { label: 'When?', value: 'Monday\nmorning', contactField: null },
  ],
  consents: [],
  ip: '203.0.113.7',
  userAgent: 'Mozilla/5.0 (test)',
  ...more,
});
const send = (submission: WebsiteFormSubmission, options?: WebsiteFormOptions, id = mine) =>
  within(id, () => contacts.fromWebsiteForm(getContext(), submission, options));

const contactOf = (id: string | null) =>
  db((d) => d.contact.findFirstOrThrow({ where: { id: id ?? '' } }));
const timeline = (contactId: string | null) =>
  db((d) =>
    d.contactEvent.findMany({ where: { contactId: contactId ?? '' }, orderBy: { id: 'asc' } }),
  );
const consentsOf = (contactId: string | null) =>
  db((d) => d.contactConsent.findMany({ where: { contactId: contactId ?? '' } }));
const leadEvents = async (leadId?: string | null) =>
  (await db((d) => d.outboxEvent.findMany({ where: { jobName: 'lead.received' } })))
    .map((row) => row.payload as { event: unknown })
    .map((payload) => leadReceivedEventSchema.parse(payload.event))
    .filter((event) => leadId === undefined || event.entityId === leadId);

describe('who it is', () => {
  it('creates a new contact, with its timeline, lead.received and a log without personal data', async () => {
    const who = {
      name: '  Asha   Rao ',
      phone: '098400 12345',
      email: ' Asha@Example.com ',
      city: 'Chennai',
    };
    const input = form(who);
    const result = await send(input);
    expect(result).toEqual({
      outcome: 'created',
      contactId: expect.any(String) as string,
      leadId: expect.any(String) as string,
      duplicateFlagged: false,
      previousLeadStatus: null,
      campaign: null,
      repeated: false,
    });
    expect(await contactOf(result.contactId)).toMatchObject({
      name: 'Asha Rao',
      phone: '+919840012345',
      email: 'asha@example.com',
      city: 'Chennai',
      source: 'form',
      leadStatus: 'new',
    });
    const events = await timeline(result.contactId);
    expect(events.map((event) => event.type)).toEqual(['contact.created', 'form.submitted']);
    expect(events[1]?.data).toMatchObject({
      leadId: result.leadId,
      formName: 'Book a check-up',
      pagePath: '/offers/check-up',
      outcome: 'created',
      consentGiven: { whatsapp: false, email: false },
    });
    expect((events[1]?.data as { answers: object[] }).answers).toContainEqual({
      question: 'When?',
      answer: 'Monday\nmorning',
    });
    const [event, ...more] = await leadEvents(result.leadId);
    expect(more).toEqual([]);
    expect(event).toMatchObject({
      source: 'website_form',
      businessId: mine,
      data: {
        contactId: result.contactId,
        contactOutcome: 'created',
        hasPhone: true,
        hasEmail: true,
        meta: null,
        website: { siteId, formId, submissionId: input.submissionId, campaignId: null, adId: null },
      },
    });
    const log = JSON.stringify(await activityOf(database, mine));
    expect(log).toContain('website.lead_received');
    for (const personal of ['Asha', '9840012345', 'asha@', 'Monday', '203.0.113.7']) {
      expect(log).not.toContain(personal);
    }
  });

  it('matches an existing contact, fills only what is empty, and says Lost is back', async () => {
    const { phone, email } = person();
    const first = await send(form({ phone, name: 'Ravi' }));
    await db((d) =>
      d.contact.update({ where: { id: first.contactId ?? '' }, data: { leadStatus: 'lost' } }),
    );
    const again = await send(form({ phone, email, name: 'Another name' }));
    expect(again).toMatchObject({
      outcome: 'matched',
      contactId: first.contactId,
      previousLeadStatus: 'lost',
      duplicateFlagged: false,
    });
    expect(await contactOf(first.contactId)).toMatchObject({
      name: 'Ravi',
      email,
      leadStatus: 'new',
    });
    expect((await leadEvents(again.leadId)).map((e) => e.data.contactOutcome)).toEqual(['matched']);
    // A customer stays a customer.
    await db((d) =>
      d.contact.update({ where: { id: first.contactId ?? '' }, data: { leadStatus: 'contacted' } }),
    );
    expect((await send(form({ phone }))).previousLeadStatus).toBe('contacted');
    expect((await contactOf(first.contactId)).leadStatus).toBe('contacted');
  });

  it('phone of one contact and email of another: the phone counts and the pair is flagged once', async () => {
    const [one, two] = [person(), person()];
    const a = await send(form(one));
    const b = await send(form(two));
    const mixed = await send(form({ phone: one.phone, email: two.email }));
    expect(mixed).toMatchObject({
      outcome: 'matched',
      contactId: a.contactId,
      duplicateFlagged: true,
    });
    const repeat = await send(form({ phone: one.phone, email: two.email }));
    expect(repeat.duplicateFlagged).toBe(false);
    const flags = await db((d) =>
      d.contactDuplicate.findMany({
        where: { OR: [{ contactAId: b.contactId ?? '' }, { contactBId: b.contactId ?? '' }] },
      }),
    );
    expect(flags).toHaveLength(1);
  });

  it('without a usable phone or email: nothing is written, and no lead.received', async () => {
    const count = () =>
      db(async (d) => [
        await d.contact.count(),
        await d.websiteLead.count(),
        await d.contactConsent.count(),
      ]);
    const before = await count();
    const events = (await leadEvents()).length;
    const seen: string[] = [];
    const consents = [{ channel: 'email' as const, wording: 'Email me.' }];
    for (const who of [{ name: 'Nobody' }, { phone: '12', email: 'not-an-email' }]) {
      const result = await send(form(who, { consents }), {
        inTransaction: (_tx, r) => {
          seen.push(r.outcome);
          return Promise.resolve();
        },
      });
      expect(result).toMatchObject({ outcome: 'no_contact', contactId: null, leadId: null });
    }
    // The caller still stores its own submission.
    expect(seen).toEqual(['no_contact', 'no_contact']);
    expect(await count()).toEqual(before);
    expect(await leadEvents()).toHaveLength(events);
  });

  it('two new visitors with the same phone at the same moment are one contact', async () => {
    const { phone } = person();
    const results = await Promise.all([send(form({ phone })), send(form({ phone }))]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['created', 'matched']);
    expect(new Set(results.map((r) => r.contactId)).size).toBe(1);
  });

  it('stores what a hostile browser sends without failing', async () => {
    const result = await send(
      form(
        { ...person(), name: 'A\u0000sha \ud800' },
        { userAgent: 'x'.repeat(5000), utm: { source: `\u0000${'y'.repeat(5000)}` } },
      ),
    );
    expect(result.outcome).toBe('created');
  });
});

describe('consent', () => {
  it('only from the boxes that were ticked, with the exact wording and where it was given', async () => {
    const none = await send(form(person()));
    expect(await consentsOf(none.contactId)).toEqual([]);
    const wording = '  Yes, Sunrise Dental may message me on WhatsApp. ';
    const one = await send(form(person(), { consents: [{ channel: 'whatsapp', wording }] }));
    expect(await consentsOf(one.contactId)).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        status: 'granted',
        source: 'form',
        wording,
        ipAddress: '203.0.113.7',
        pagePath: '/offers/check-up',
        userAgent: 'Mozilla/5.0 (test)',
      }),
    ]);
    expect((await leadEvents(one.leadId))[0]?.data.consentGiven).toEqual({
      whatsapp: true,
      email: false,
    });
  });

  it('refuses an empty wording and the same channel twice', async () => {
    const box = { channel: 'email' as const, wording: 'Email me.' };
    for (const consents of [[{ ...box, wording: ' ' }], [box, box]]) {
      await expect(send(form(person(), { consents }))).rejects.toThrow();
    }
  });
});

describe('the campaign', () => {
  const newCampaign = (businessId: string) =>
    db(async (d) => {
      const account = { adAccountExternalId: '1001', adAccountName: 'Sunrise Ads' };
      const draft = await d.campaignDraft.create({
        data: {
          businessId,
          ...account,
          adAccountCurrency: 'INR',
          adAccountTimezone: 'Asia/Kolkata',
          schemaVersion: 1,
          status: 'submitted',
          createdByType: 'system',
        },
      });
      const campaign = await d.campaign.create({
        data: {
          businessId,
          ...account,
          draftId: draft.id,
          status: 'active',
          name: 'Check-ups',
          goal: 'leads',
          leadMethod: 'landing_page',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          budgetMinor: 50_000n,
          budgetType: 'daily',
          budgetLevel: 'ad_set',
          requestedByType: 'system',
        },
      });
      const part = { businessId, campaignId: campaign.id, name: 'Check-ups' };
      const adSet = await d.adSet.create({ data: part });
      const creative = await d.adCreative.create({ data: part });
      const ad = await d.ad.create({
        data: { businessId, adSetId: adSet.id, creativeId: creative.id, name: 'Check-ups' },
      });
      return { campaignId: campaign.id, adId: ad.id };
    }, businessId);
  const tagged = async (campaign: string, content?: string) => {
    const utm = { source: 'facebook', campaign, ...(content === undefined ? {} : { content }) };
    const result = await send(form(person(), { utm }));
    const lead = await db((d) =>
      d.websiteLead.findFirstOrThrow({ where: { id: result.leadId ?? '' } }),
    );
    // What the address said is kept, whatever it was.
    expect(lead.utm).toEqual(utm);
    expect(lead.campaignId).toBe(result.campaign?.campaignId ?? null);
    expect(lead.adId).toBe(result.campaign?.adId ?? null);
    const [event] = await leadEvents(result.leadId);
    expect(event?.data.website).toMatchObject({ campaignId: lead.campaignId, adId: lead.adId });
    return result.campaign;
  };

  it('is linked when the tags are this business’s own; every other tag is text only', async () => {
    const [first, second, foreign] = [
      await newCampaign(mine),
      await newCampaign(mine),
      await newCampaign(theirs),
    ];
    const alone = { campaignId: first.campaignId, adId: null };
    expect(await tagged(first.campaignId, first.adId)).toEqual(first);
    expect(await tagged(first.campaignId)).toEqual(alone);
    expect(await tagged(first.campaignId, 'blue-banner')).toEqual(alone);
    expect(await tagged('January', first.adId)).toEqual(first);
    // An ad of another campaign: we cannot tell which is right.
    expect(await tagged(first.campaignId, second.adId)).toBeNull();
    expect(await tagged('January')).toBeNull();
    // Another business's: as if it did not exist.
    expect(await tagged(foreign.campaignId, foreign.adId)).toBeNull();
    expect(await tagged('January', foreign.adId)).toBeNull();
  });
});

describe('safety', () => {
  it('the same submission again returns the first result and writes nothing', async () => {
    const input = form(person(), { consents: [{ channel: 'email', wording: 'Email me.' }] });
    let hooks = 0;
    const options = {
      inTransaction: () => {
        hooks += 1;
        return Promise.resolve();
      },
    };
    const first = await send(input, options);
    const second = await send(input, options);
    expect(second).toEqual({ ...first, repeated: true });
    expect(hooks).toBe(1);
    expect(await leadEvents(first.leadId)).toHaveLength(1);
    expect(await consentsOf(first.contactId)).toHaveLength(1);
    const twice = form(person());
    const both = await Promise.all([send(twice), send(twice)]);
    expect(both.map((r) => r.repeated).sort()).toEqual([false, true]);
    expect(both[0].leadId).toBe(both[1].leadId);
  });

  it('what the caller stores goes in together, or not at all', async () => {
    const who = person();
    const failing = send(form(who), { inTransaction: () => Promise.reject(new Error('no')) });
    await expect(failing).rejects.toThrow('no');
    expect(await db((d) => d.contact.count({ where: { email: who.email } }))).toBe(0);
  });

  it('works only in the business of the context', async () => {
    const who = person();
    const smuggled = { ...form(who), businessId: theirs };
    await expect(send(smuggled)).rejects.toThrow();
    // A context kept from another request.
    const kept = await within(theirs, () => Promise.resolve(getContext()));
    await expect(within(mine, () => contacts.fromWebsiteForm(kept, form(who)))).rejects.toThrow(
      ContextError,
    );
    // The same person in two businesses: two contacts, neither knows of the other.
    const here = await send(form(who));
    const there = await send(form(who), undefined, theirs);
    expect(there).toMatchObject({ outcome: 'created' });
    expect(there.contactId).not.toBe(here.contactId);
    expect(await db((d) => d.websiteLead.count({ where: { id: here.leadId ?? '' } }), theirs)).toBe(
      0,
    );
  });
});
