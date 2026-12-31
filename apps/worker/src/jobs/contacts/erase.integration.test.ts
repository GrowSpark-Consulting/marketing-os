/**
 * The erase job (day 11; CLAUDE.md rule 19; D19), real PostgreSQL: it removes the contact, its tag
 * links, duplicate flags, consent proof, timeline, its Meta leads with their raw payloads (day 16)
 * and the business's idempotency records that hold
 * its IDs; it keeps other contacts, other records and other businesses' data; the activity log keeps
 * its entries and gets `contact.erased` with counts only. A contact whose erase was not requested is
 * never removed, and a second run does nothing.
 */
import { randomUUID } from 'node:crypto';
import { leadNodeSchema } from '@marketing-os/connector-meta';
import { fixture } from '@marketing-os/connector-meta/testing';
import { createLogger, getContext, recordActivity } from '@marketing-os/core';
import { BUSINESS_TABLES, createMaintenanceStore } from '@marketing-os/db/maintenance';
import { contactEraseJob, contacts, createMetaLeads } from '@marketing-os/gateway';
import { afterAll, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../../test/brain-harness.js';
import { contactEraseHandler } from './erase.js';

const harness = createBrainHarness('erase');
const { database } = harness;
const handler = contactEraseHandler({ maintenance: createMaintenanceStore(database) });

afterAll(async () => {
  await database.close();
});

const system = <T>(business: TestBusiness, fn: () => Promise<T>) =>
  harness.as(business, fn, 'system');

async function contact(business: TestBusiness, phone: string, eraseRequested: boolean) {
  return system(business, async () => {
    const now = new Date();
    const row = await getContext().db.contact.create({
      data: {
        businessId: business.businessId,
        name: 'Asha Rao',
        phone,
        email: 'asha@example.com',
        source: 'manual',
        createdByType: 'system',
        ...(eraseRequested ? { eraseRequestedAt: now, deletedAt: now } : {}),
      },
      select: { id: true },
    });
    return row.id;
  });
}

async function storedResponse(business: TestBusiness, body: object, expiresAt: Date) {
  const row = await database.forBusiness(business.businessId).idempotencyKey.create({
    data: {
      businessId: business.businessId,
      userId: business.userId,
      key: `key-${randomUUID()}`,
      fingerprint: 'f'.repeat(64),
      responseStatus: 201,
      responseBody: body,
      lockedUntil: expiresAt,
      expiresAt,
    },
    select: { id: true },
  });
  return row.id;
}

async function setUp(business: TestBusiness) {
  const target = await contact(business, '+919840011111', true);
  const other = await contact(business, '+919840011111', false);
  const ids = await system(business, async () => {
    const db = getContext().db;
    const tag = await db.contactTag.create({
      data: { businessId: business.businessId, name: 'VIP', nameKey: 'vip' },
      select: { id: true },
    });
    for (const contactId of [target, other]) {
      await db.contactTagLink.create({
        data: { businessId: business.businessId, contactId, tagId: tag.id },
      });
    }
    const consent = await db.contactConsent.create({
      data: {
        businessId: business.businessId,
        contactId: target,
        channel: 'whatsapp',
        status: 'granted',
        source: 'manual',
        wording: 'Agreed on a call.',
        recordedByType: 'system',
      },
      select: { id: true },
    });
    const event = await db.contactEvent.create({
      data: {
        businessId: business.businessId,
        contactId: target,
        type: 'note.added',
        actorType: 'system',
        data: { text: 'Lives at 12 MG Road' },
      },
      select: { id: true },
    });
    const [a, b] = [target, other].sort() as [string, string];
    const duplicate = await db.contactDuplicate.create({
      data: {
        businessId: business.businessId,
        contactAId: a,
        contactBId: b,
        matchedPhone: '+919840011111',
      },
      select: { id: true },
    });
    // Day 16: a lead from a Meta instant form, with its raw payload (kept 30 days).
    const lead = await db.metaLead.create({
      data: {
        businessId: business.businessId,
        metaLeadId: '5001001001',
        metaFormId: '4001001001',
        metaPageId: '2001001001',
        contactId: target,
        contactOutcome: 'created',
        via: 'webhook',
        submittedAt: new Date(),
      },
      select: { id: true },
    });
    await db.metaLeadPayload.create({
      data: {
        businessId: business.businessId,
        leadId: lead.id,
        payload: { field_data: [{ name: 'full_name', values: ['Asha Rao'] }] },
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
      },
    });
    // Day 23: a lead from a form on the website.
    await db.websiteLead.create({
      data: {
        businessId: business.businessId,
        submissionId: randomUUID(),
        siteId: randomUUID(),
        formId: randomUUID(),
        pagePath: '/contact',
        contactId: target,
        outcome: 'matched',
        submittedAt: new Date(),
      },
    });
    // Week 7: the instant reply to it.
    await db.leadReply.create({
      data: {
        businessId: business.businessId,
        leadId: randomUUID(),
        contactId: target,
        status: 'sent',
        channel: 'whatsapp',
        leadReceivedAt: new Date(),
      },
    });
    // Week 5: the touch the contact points at.
    const touch = await db.contactTouch.create({
      data: {
        businessId: business.businessId,
        contactId: target,
        source: 'website_form',
        ref: 'lead:1',
        occurredAt: new Date(),
      },
    });
    await db.contact.update({
      where: { id: target },
      data: { firstTouchId: touch.id, lastTouchId: touch.id },
    });
    await recordActivity('contact.created', { type: 'contact', id: target }, null, {
      source: 'manual',
    });
    return { tagId: tag.id, consentId: consent.id, eventId: event.id, duplicateId: duplicate.id };
  });
  return { target, other, ...ids };
}

describe('contacts.erase job', () => {
  it('removes the contact and everything about it, and logs counts only', async () => {
    const a = await harness.createBusiness('a');
    const b = await harness.createBusiness('b');
    const f = await setUp(a);
    const later = new Date(Date.now() + 60 * 60_000);
    const holdsContact = await storedResponse(a, { id: f.target, name: 'Asha Rao' }, later);
    const holdsConsent = await storedResponse(a, { id: f.consentId, channel: 'whatsapp' }, later);
    const holdsEvent = await storedResponse(a, { id: f.eventId, type: 'note.added' }, later);
    const unrelated = await storedResponse(a, { id: f.other, name: 'Someone else' }, later);
    // Another business's record is never touched, even if it held the same text.
    const otherBusiness = await storedResponse(b, { id: f.target }, later);

    const result = await harness.run(handler, {
      ...harness.base(a),
      contactId: f.target,
    });
    expect(result).toEqual({
      erased: true,
      tagLinks: 1,
      duplicates: 1,
      consents: 1,
      timelineEvents: 1,
      metaLeads: 1,
      websiteLeads: 1,
      touches: 1,
      leadReplies: 1,
      idempotencyRecords: 3,
    });

    await system(a, async () => {
      const db = getContext().db;
      expect(await db.contact.findMany({ select: { id: true } })).toEqual([{ id: f.other }]);
      expect(await db.contactConsent.count()).toBe(0);
      expect(await db.contactEvent.count()).toBe(0);
      expect(await db.contactDuplicate.count()).toBe(0);
      expect(await db.metaLead.count()).toBe(0);
      expect(await db.websiteLead.count()).toBe(0);
      expect(await db.contactTouch.count()).toBe(0);
      expect(await db.leadReply.count()).toBe(0);
      expect(await db.metaLeadPayload.count()).toBe(0);
      expect(await db.contactTagLink.findMany({ select: { contactId: true } })).toEqual([
        { contactId: f.other },
      ]);
      expect(await db.contactTag.count()).toBe(1);
      const left = (await db.idempotencyKey.findMany({ select: { id: true } })).map((r) => r.id);
      expect(left).toEqual([unrelated]);
      expect(left).not.toContain(holdsContact);
      expect(left).not.toContain(holdsConsent);
      expect(left).not.toContain(holdsEvent);

      // The log keeps its entries (append-only) and gains contact.erased with counts only.
      const log = await db.activityLog.findMany({
        where: { entityType: 'contact', entityId: f.target },
        orderBy: { id: 'asc' },
      });
      expect(log.map((e) => e.action)).toEqual(['contact.created', 'contact.erased']);
      expect(log[1]).toMatchObject({
        actorType: 'system',
        metadata: {
          tagLinks: 1,
          duplicates: 1,
          consents: 1,
          timelineEvents: 1,
          metaLeads: 1,
          websiteLeads: 1,
          touches: 1,
          leadReplies: 1,
          idempotencyRecords: 3,
        },
      });
      const text = JSON.stringify(log);
      for (const personal of ['Asha', '+919840011111', 'asha@example.com', 'MG Road']) {
        expect(text).not.toContain(personal);
      }
    });
    await system(b, async () => {
      const left = await getContext().db.idempotencyKey.findMany({ select: { id: true } });
      expect(left).toEqual([{ id: otherBusiness }]);
    });

    // A second run (a retry) finds nothing and logs nothing.
    expect(await harness.run(handler, { ...harness.base(a), contactId: f.target })).toEqual({
      erased: false,
    });
  });

  it('an erased person does not come back: Meta still has the lead, and sends it again (Week 10)', async () => {
    const a = await harness.createBusiness('back');
    const b = await harness.createBusiness('back-other');
    const leads = createMetaLeads({ vault: null, meta: null });
    const node = (id: string) =>
      leadNodeSchema.parse({ ...(fixture('lead').body as object), id, form_id: '4001001001' });
    const source = { pageId: '2001001001', formId: '4001001001', adId: null };
    const fromMeta = (business: TestBusiness, id: string, via: 'webhook' | 'safety_net') =>
      system(business, () => leads.store(node(id), { ...source, via }));
    const announced = (id: string) =>
      system(a, () =>
        leads.accept({
          leadId: id,
          pageId: source.pageId,
          formId: source.formId,
          adId: null,
          createdTime: null,
        }),
      );
    // One lead came by webhook, one was found by the safety net and has no webhook event of its own.
    expect(await announced('5001001001')).toBe('queued');
    await fromMeta(a, '5001001001', 'webhook');
    await fromMeta(a, '5001001002', 'safety_net');
    const [person, ...more] = await system(a, () =>
      getContext().db.contact.findMany({ select: { id: true } }),
    );
    expect(more).toEqual([]);
    const contactId = person?.id ?? '';
    await system(a, () =>
      getContext().db.contact.update({
        where: { id: contactId },
        data: { eraseRequestedAt: new Date(), deletedAt: new Date() },
      }),
    );
    expect(await harness.run(handler, { ...harness.base(a), contactId })).toMatchObject({
      erased: true,
      metaLeads: 2,
    });

    for (const id of ['5001001001', '5001001002']) {
      expect(await announced(id)).toBe('duplicate');
      for (const via of ['webhook', 'safety_net'] as const) {
        expect(await fromMeta(a, id, via)).toEqual({ outcome: 'duplicate', leadId: null });
      }
      const processed = await system(a, () =>
        leads.process({
          metaLeadId: id,
          pageId: source.pageId,
          webhookEventId: randomUUID(),
          logger: createLogger({ level: 'silent' }),
        }),
      );
      expect(processed).toBe('duplicate');
    }
    await system(a, async () => {
      const db = getContext().db;
      expect(await db.contact.count()).toBe(0);
      expect(await db.metaLead.count()).toBe(0);
      // What stays for 30 days: two IDs, nothing about the person.
      const events = await db.webhookEvent.findMany();
      expect(events.map((e) => [e.eventKey, e.status, e.payload]).sort()).toEqual([
        ['leadgen:2001001001:5001001001', 'processed', {}],
        ['leadgen:2001001001:5001001002', 'processed', {}],
      ]);
      // A new enquiry of the same person is a new lead: they asked again.
      expect((await leads.store(node('5001001003'), { ...source, via: 'webhook' })).outcome).toBe(
        'stored',
      );
    });
    // Another business that has the same lead is not touched.
    expect((await fromMeta(b, '5001001001', 'webhook')).outcome).toBe('stored');
  });

  it('no detail of the person is left in any table of the business (Week 10)', async () => {
    const a = await harness.createBusiness('nothing-left');
    // Unlikely words, so that a match anywhere is this person.
    const details = ['Zyxwara', '9840077123', 'zyxwara.q@example.com', 'Quillpur', '203.0.113.77'];
    const leads = createMetaLeads({ vault: null, meta: null });
    const contactId = await system(a, async () => {
      const lead = fixture('lead').body as { field_data: { name: string; values: string[] }[] };
      const told: Record<string, string> = {
        full_name: 'Zyxwara Rao',
        phone_number: '+919840077123',
        email: 'zyxwara.q@example.com',
        city: 'Quillpur',
      };
      const { leadId } = await leads.store(
        leadNodeSchema.parse({
          ...lead,
          id: '5001001077',
          form_id: '4001001001',
          field_data: Object.entries(told).map(([name, value]) => ({ name, values: [value] })),
        }),
        { via: 'webhook', pageId: '2001001001', formId: '4001001001', adId: null },
      );
      const row = await getContext().db.metaLead.findFirstOrThrow({
        where: { id: leadId ?? '' },
        select: { contactId: true },
      });
      // The same person on the website, with consent, and once more with another name for the duplicate check.
      for (const name of ['Zyxwara Rao', 'Zyxwara R']) {
        await contacts.fromWebsiteForm(getContext(), {
          siteId: randomUUID(),
          formId: randomUUID(),
          formName: 'Book a visit',
          submissionId: randomUUID(),
          pagePath: '/visit',
          fields: [
            { label: 'Name', value: name, contactField: 'name' },
            { label: 'Phone', value: '98400 77123', contactField: 'phone' },
            { label: 'Note', value: 'I live in Quillpur', contactField: null },
          ],
          consents: [{ channel: 'whatsapp', wording: 'Yes, message me.' }],
          utm: { source: 'newsletter' },
          ip: '203.0.113.77',
          userAgent: 'Test Browser 1.0',
        });
      }
      return row.contactId ?? '';
    });
    /** Tables of this business whose rows hold one of the details, read through the tenant client. */
    const holding = () =>
      system(a, async () => {
        const db = getContext().db as unknown as Record<
          string,
          { findMany?: () => Promise<unknown[]> }
        >;
        const text = (rows: unknown) =>
          JSON.stringify(rows, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
        const found: string[] = [];
        let read = 0;
        for (const model of Object.keys(db)) {
          if (model.startsWith('$') || model.startsWith('_')) continue;
          const rows = await db[model]?.findMany?.().catch((error: unknown) => {
            // Sealed (secrets) or not a business table.
            if ((error as Error).name === 'TenantIsolationError') return null;
            throw error;
          });
          if (rows === null || rows === undefined) continue;
          read += 1;
          if (details.some((detail) => text(rows).includes(detail))) found.push(model);
        }
        // Every business table but the sealed one was looked at.
        expect(read).toBeGreaterThanOrEqual(BUSINESS_TABLES.length - 1);
        return found.sort();
      });
    expect(await holding()).toEqual(
      expect.arrayContaining(['contact', 'contactConsent', 'contactEvent', 'metaLeadPayload']),
    );
    await system(a, () =>
      getContext().db.contact.updateMany({
        data: { eraseRequestedAt: new Date(), deletedAt: new Date() },
      }),
    );
    const everybody = await system(a, () =>
      getContext().db.contact.findMany({ select: { id: true } }),
    );
    expect(everybody.map((c) => c.id)).toContain(contactId);
    for (const { id } of everybody) {
      expect(await harness.run(handler, { ...harness.base(a), contactId: id })).toMatchObject({
        erased: true,
      });
    }
    expect(await holding()).toEqual([]);
  });

  it('never removes a contact whose erase was not requested', async () => {
    const a = await harness.createBusiness('keep');
    const kept = await contact(a, '+919840022222', false);
    expect(await harness.run(handler, { ...harness.base(a), contactId: kept })).toEqual({
      erased: false,
    });
    await system(a, async () => {
      expect(await getContext().db.contact.count()).toBe(1);
    });
  });

  it('is the contacts.erase job type, on the default queue', () => {
    expect(handler.type).toBe(contactEraseJob);
    expect(contactEraseJob.queue).toBe('default');
  });
});
