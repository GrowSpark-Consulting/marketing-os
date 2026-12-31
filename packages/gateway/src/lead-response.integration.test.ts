/**
 * A new lead from a website form until the team called (Week 7; D43, D44), on the real PostgreSQL with fake messaging
 * providers. Meta leads take the same way: apps/api, meta-leads.integration.test.ts.
 */
import { randomUUID } from 'node:crypto';
import {
  LEAD_REPLY_MAX_AGE_HOURS,
  WEEKDAYS,
  type LeadReplyChannel,
  type WebsiteFormSubmission,
} from '@marketing-os/contracts';
import {
  ContextError,
  getContext,
  noopErrorReporter,
  ServiceUnavailableError,
} from '@marketing-os/core';
import { OWNER_PAUSE_SETTING } from '@marketing-os/ai';
import { eventHandlers } from '@marketing-os/queue';
import { deliverOutbox } from '@marketing-os/queue/testing';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { contacts } from './contacts-service.js';
import { leadAlertConsumer, leadFollowUpHandler } from './lead-alerts.js';
import { createLeadReplies, leadReplyTimes } from './lead-reply.js';
import { APPROVER_ROLES, notifyRoles } from './notifications.js';
import type { PolicySource } from './policy-table.js';
import {
  LEAD_FOLLOW_UP_SETTING,
  LEAD_QUIET_HOURS_SETTING,
  LEAD_REPLY_RETURNING_SETTING,
} from './settings.js';
import { fakeLeadReplySender, type FakeLeadReplySender } from './testing.js';
import {
  activityOf,
  asSystemTest,
  createTestBusiness,
  silentLogger,
  testDatabase,
  type TestBusiness,
} from './test/support.js';

const HOUR = 60 * 60 * 1000;
const database = testDatabase();
afterAll(() => database.close());

let business: TestBusiness;
let whatsapp: FakeLeadReplySender;
let email: FakeLeadReplySender;
let clock: { now: Date };
beforeEach(async () => {
  business = await createTestBusiness(database, 'lead-response');
  whatsapp = fakeLeadReplySender('whatsapp');
  email = fakeLeadReplySender('email');
  clock = { now: new Date() };
});

const within = <T>(work: () => Promise<T>, id = business.businessId) =>
  asSystemTest(database, id, work);
const db = <T>(work: (db: ReturnType<typeof getContext>['db']) => Promise<T>) =>
  within(() => work(getContext().db));
const service = (platform: PolicySource = database.platform) =>
  createLeadReplies({ platform, senders: [whatsapp, email], now: () => clock.now });

/** Runs every job that is due, until nothing new is queued. */
async function deliver(replies = service()) {
  const jobs = [
    ...eventHandlers([replies.consumer, leadAlertConsumer], () => clock.now),
    leadFollowUpHandler(() => clock.now),
  ];
  const runtime = { database, logger: silentLogger, errorReporter: noopErrorReporter };
  const { businessId } = business;
  while ((await deliverOutbox(businessId, jobs, runtime, () => clock.now)) > 0);
}
const wait = (ms: number) => {
  clock.now = new Date(clock.now.getTime() + ms);
};

let n = 0;
interface Visitor {
  phone?: string;
  email?: string;
}
const visitor = (): Required<Visitor> => {
  n += 1;
  return { phone: `+9198411${String(10_000 + n)}`, email: `lead${String(n)}@example.com` };
};
const form = (who: Visitor, consents: LeadReplyChannel[]): WebsiteFormSubmission => ({
  submissionId: randomUUID(),
  siteId: randomUUID(),
  formId: randomUUID(),
  formName: 'Book a check-up',
  pagePath: '/offers',
  fields: (['phone', 'email'] as const).flatMap((field) =>
    who[field] === undefined ? [] : [{ label: field, value: who[field], contactField: field }],
  ),
  consents: consents.map((channel) => ({ channel, wording: `Yes, ${channel} is fine.` })),
  ip: '203.0.113.7',
  userAgent: 'test',
});
/** A visitor sends a form; what the worker does with it runs in `deliver`. */
async function lead(who: Visitor, consents: LeadReplyChannel[]) {
  const result = await within(() =>
    contacts.fromWebsiteForm(getContext(), form(who, consents), { now: () => clock.now }),
  );
  if (result.contactId === null || result.leadId === null) throw new Error('no contact');
  return { contactId: result.contactId, leadId: result.leadId };
}

const replyTo = (leadId: string) => db((d) => d.leadReply.findFirst({ where: { leadId } }));
const timeline = (contactId: string) =>
  db((d) => d.contactEvent.findMany({ where: { contactId, type: 'lead.reply_sent' } }));
const notes = (type: string) => db((d) => d.notification.findMany({ where: { type } }));
const setting = (key: string, value: object) =>
  db((d) => d.businessSetting.create({ data: { businessId: business.businessId, key, value } }));
const eligible = (contactId: string, channel: LeadReplyChannel, replies = service()) =>
  within(() => replies.checkEligibility(getContext(), { contactId, channel }));

describe('a new lead with consent', () => {
  it('gets one WhatsApp message, a timeline entry and a measured reply time; the team is told', async () => {
    const { contactId, leadId } = await lead(visitor(), ['whatsapp', 'email']);
    wait(4_000);
    await deliver();
    expect(whatsapp.sent).toMatchObject([{ contactId, leadId }]);
    expect(email.calls).toEqual([]);
    expect(await replyTo(leadId)).toMatchObject({
      status: 'sent',
      channel: 'whatsapp',
      contactId,
      firstAttemptMs: 4_000,
      messageId: `fake-${whatsapp.sent[0]?.idempotencyKey ?? ''}`,
      skipped: {},
    });
    expect(await timeline(contactId)).toMatchObject([{ data: { leadId, channel: 'whatsapp' } }]);
    expect(await notes('lead.new')).toMatchObject([
      { membershipId: business.owner.membershipId, entityId: contactId },
    ]);
    const log = (await activityOf(database, business.businessId)).filter((entry) =>
      entry.action.startsWith('contact.lead_reply'),
    );
    expect(log).toMatchObject([
      {
        action: 'contact.lead_reply_sent',
        actorType: 'system',
        metadata: { leadId, channel: 'whatsapp', firstAttemptMs: 4_000 },
      },
    ]);
    expect(await within(() => leadReplyTimes(new Date(clock.now.getTime() - HOUR)))).toEqual({
      answered: 1,
      inTime: 1,
      medianMs: 4_000,
      skipped: 0,
    });
  });

  it('the same event again never sends twice', async () => {
    const { contactId } = await lead(visitor(), ['whatsapp']);
    await deliver();
    // The relay queues every row once more, as after a crash between queueing and marking it.
    await db((d) => d.outboxEvent.updateMany({ data: { sentAt: null } }));
    await deliver();
    expect(whatsapp.calls).toHaveLength(1);
    expect(await timeline(contactId)).toHaveLength(1);
    expect(await notes('lead.new')).toHaveLength(1);
  });

  it('a stop after the message went out: the provider is asked with the same key, one message', async () => {
    const { leadId } = await lead(visitor(), ['whatsapp']);
    await deliver();
    // As if the process had stopped before it could note "sent".
    await db((d) => d.leadReply.updateMany({ data: { status: 'sending', sentAt: null } }));
    await db((d) =>
      d.eventDelivery.updateMany({
        where: { consumer: 'lead_reply' },
        data: { status: 'processing', attempts: 1 },
      }),
    );
    await db((d) =>
      d.outboxEvent.updateMany({ where: { jobName: 'event.deliver' }, data: { sentAt: null } }),
    );
    await deliver();
    expect(whatsapp.calls).toHaveLength(2);
    expect(new Set(whatsapp.calls.map((call) => call.idempotencyKey)).size).toBe(1);
    expect(whatsapp.sent).toHaveLength(1);
    expect(await replyTo(leadId)).toMatchObject({ status: 'sent' });
  });

  it('an outage of the provider: tried again, the time to the first try stays', async () => {
    whatsapp.failures.push(new ServiceUnavailableError(), new ServiceUnavailableError());
    const { leadId } = await lead(visitor(), ['whatsapp']);
    wait(2_000);
    await deliver();
    expect(await replyTo(leadId)).toMatchObject({
      status: 'sending',
      lastError: 'SERVICE_UNAVAILABLE',
    });
    // The team does not wait for it.
    expect(await notes('lead.new')).toHaveLength(1);
    wait(5_000);
    await deliver();
    wait(15_000);
    await deliver();
    expect(whatsapp.sent).toHaveLength(1);
    expect(await replyTo(leadId)).toMatchObject({
      status: 'sent',
      firstAttemptMs: 2_000,
      lastError: null,
    });
  });
});

describe('email when WhatsApp is not possible', () => {
  it('no consent for WhatsApp, or no phone', async () => {
    const consent = await lead(visitor(), ['email']);
    const phone = await lead({ email: visitor().email }, ['email']);
    await deliver();
    expect(whatsapp.calls).toEqual([]);
    expect(email.sent.map((s) => s.leadId).sort()).toEqual([consent.leadId, phone.leadId].sort());
    expect(await replyTo(consent.leadId)).toMatchObject({
      channel: 'email',
      status: 'sent',
      skipped: { whatsapp: 'no_consent' },
    });
    expect(await replyTo(phone.leadId)).toMatchObject({ skipped: { whatsapp: 'no_phone' } });
  });

  it('no approved WhatsApp template, or the number is not on WhatsApp', async () => {
    whatsapp.template = false;
    const template = await lead(visitor(), ['whatsapp', 'email']);
    await deliver();
    whatsapp.template = true;
    whatsapp.undeliverable = true;
    const number = await lead(visitor(), ['whatsapp', 'email']);
    await deliver();
    expect(await replyTo(template.leadId)).toMatchObject({
      channel: 'email',
      skipped: { whatsapp: 'no_template' },
    });
    expect(await replyTo(number.leadId)).toMatchObject({
      channel: 'email',
      status: 'sent',
      skipped: { whatsapp: 'undeliverable' },
    });
    expect(email.sent).toHaveLength(2);
  });
});

describe('no message', () => {
  it('without consent nothing is sent, and the team is still told', async () => {
    const { leadId, contactId } = await lead(visitor(), []);
    await deliver();
    expect([...whatsapp.calls, ...email.calls]).toEqual([]);
    expect(await replyTo(leadId)).toMatchObject({
      status: 'skipped',
      skipped: { whatsapp: 'no_consent', email: 'no_consent' },
      firstAttemptAt: null,
      firstAttemptMs: null,
    });
    expect(await timeline(contactId)).toEqual([]);
    expect(await notes('lead.new')).toHaveLength(1);
    expect(await within(() => leadReplyTimes(new Date(0)))).toEqual({
      answered: 0,
      inTime: 0,
      medianMs: null,
      skipped: 1,
    });
  });

  it('not for a contact that is being erased', async () => {
    const { contactId } = await lead(visitor(), ['whatsapp']);
    await db((d) =>
      d.contact.update({ where: { id: contactId }, data: { eraseRequestedAt: new Date() } }),
    );
    expect(await eligible(contactId, 'whatsapp')).toEqual({ eligible: false, reason: 'not_found' });
    await deliver();
    expect(whatsapp.calls).toEqual([]);
    expect(await notes('lead.new')).toEqual([]);
  });

  it('not a day late, e.g. when somebody retries an old event by hand', async () => {
    const { leadId } = await lead(visitor(), ['whatsapp']);
    wait((LEAD_REPLY_MAX_AGE_HOURS + 1) * HOUR);
    await deliver();
    expect(whatsapp.calls).toEqual([]);
    expect(await replyTo(leadId)).toMatchObject({ skipped: { whatsapp: 'too_late' } });
  });
});

describe('a person who enquires again', () => {
  it('gets one instant reply in 24 hours, on whatever channel; then again one', async () => {
    const who = visitor();
    const first = await lead(who, ['whatsapp', 'email']);
    await deliver();
    wait(HOUR);
    const second = await lead(who, ['whatsapp', 'email']);
    expect(second.contactId).toBe(first.contactId);
    await deliver();
    expect(whatsapp.sent).toHaveLength(1);
    expect(email.sent).toHaveLength(0);
    expect(await replyTo(second.leadId)).toMatchObject({
      status: 'skipped',
      skipped: { whatsapp: 'replied_recently', email: 'replied_recently' },
    });
    // The team hears of both.
    expect(await notes('lead.new')).toHaveLength(2);
    wait(24 * HOUR);
    await lead(who, ['whatsapp']);
    await deliver();
    expect(whatsapp.sent).toHaveLength(2);
  });

  it('the hours are a setting of the business', async () => {
    await setting(LEAD_REPLY_RETURNING_SETTING, { hours: 1 });
    const who = visitor();
    await lead(who, ['whatsapp']);
    await deliver();
    wait(HOUR + 1000);
    await lead(who, ['whatsapp']);
    await deliver();
    expect(whatsapp.sent).toHaveLength(2);
  });

  it('two leads at the same moment get one reply', async () => {
    const who = visitor();
    await lead(who, ['whatsapp']);
    await lead(who, ['whatsapp']);
    await Promise.all([deliver(), deliver()]);
    await deliver();
    expect(whatsapp.sent).toHaveLength(1);
  });
});

describe('leadReply.checkEligibility', () => {
  it('says yes, or the first reason why not', async () => {
    const both = await lead(visitor(), ['whatsapp']);
    expect(await eligible(both.contactId, 'whatsapp')).toEqual({ eligible: true, reason: null });
    expect(await eligible(both.contactId, 'email')).toMatchObject({ reason: 'no_consent' });
    expect(await eligible(randomUUID(), 'whatsapp')).toMatchObject({ reason: 'not_found' });
    whatsapp.template = false;
    expect(await eligible(both.contactId, 'whatsapp')).toMatchObject({ reason: 'no_template' });
    const none = createLeadReplies({ platform: database.platform, senders: [] });
    expect(await eligible(both.contactId, 'whatsapp', none)).toMatchObject({ reason: 'no_sender' });
    await db((d) =>
      d.contactConsent.create({
        data: {
          businessId: business.businessId,
          contactId: both.contactId,
          channel: 'whatsapp',
          status: 'withdrawn',
          source: 'manual',
          wording: 'Asked us to stop.',
          recordedByType: 'system',
        },
      }),
    );
    expect(await eligible(both.contactId, 'whatsapp')).toMatchObject({ reason: 'withdrawn' });
  });

  it("another business's contact does not exist here; a stored context is refused", async () => {
    const { contactId } = await lead(visitor(), ['whatsapp']);
    const other = await createTestBusiness(database, 'lead-response-other');
    const replies = service();
    const mine = await within(() => Promise.resolve(getContext()));
    await within(async () => {
      const ask = { contactId, channel: 'whatsapp' } as const;
      expect(await replies.checkEligibility(getContext(), ask)).toMatchObject({
        reason: 'not_found',
      });
      await expect(replies.checkEligibility(mine, ask)).rejects.toThrow(ContextError);
    }, other.businessId);
  });

  it('while an Owner has paused AI the approved template still goes out', async () => {
    await setting(OWNER_PAUSE_SETTING, {
      since: new Date().toISOString(),
      byUserId: business.owner.userId,
    });
    const { leadId, contactId } = await lead(visitor(), ['whatsapp']);
    await deliver();
    expect(await replyTo(leadId)).toMatchObject({ status: 'sent' });
    // Unless instant replies are taken off the list of what goes on.
    const strict: PolicySource = {
      listActionPolicies: () => database.platform.listActionPolicies(),
      getSetting: () => Promise.resolve([]),
    };
    expect(await eligible(contactId, 'whatsapp', service(strict))).toMatchObject({
      reason: 'ai_paused',
    });
  });

  it('follows the approval policy', async () => {
    const { contactId } = await lead(visitor(), ['whatsapp']);
    const strict: PolicySource = {
      getSetting: (key) => database.platform.getSetting(key),
      listActionPolicies: async () =>
        (await database.platform.listActionPolicies()).map((row) =>
          row.actionType === 'lead.instant_reply'
            ? {
                ...row,
                rules: JSON.parse(
                  JSON.stringify(row.rules).replaceAll('runs', 'approval'),
                ) as typeof row.rules,
              }
            : row,
        ),
    };
    expect(await eligible(contactId, 'whatsapp', service(strict))).toMatchObject({
      reason: 'needs_approval',
    });
  });
});

describe('the team', () => {
  it('is not told twice when the website module already wrote the alert with the lead', async () => {
    const admin = await business.member('admin');
    await business.member('editor');
    const submission = form(visitor(), []);
    await within(() =>
      contacts.fromWebsiteForm(getContext(), submission, {
        inTransaction: async (tx, r) => {
          await notifyRoles(
            APPROVER_ROLES,
            {
              type: 'lead.new',
              title: 'New lead from your website',
              body: 'A lead came in from "Book a check-up".',
              path: `/contacts/${r.contactId ?? ''}`,
              entity: { type: 'contact', id: r.contactId ?? '' },
              dedupeKey: `lead.new:${submission.submissionId}`,
            },
            tx,
          );
        },
      }),
    );
    await deliver();
    const told = await notes('lead.new');
    expect(told.map((note) => note.membershipId).sort()).toEqual(
      [business.owner.membershipId, admin.membershipId].sort(),
    );
    expect(told.every((note) => note.body.includes('Book a check-up'))).toBe(true);
  });

  it('is reminded once when the lead is still New after two hours', async () => {
    const who = visitor();
    const { contactId, leadId } = await lead(who, []);
    await deliver();
    const task = await db((d) =>
      d.scheduledTask.findFirstOrThrow({ where: { kind: 'lead.follow_up_reminder' } }),
    );
    expect(task).toMatchObject({ hidden: true, module: 'contacts', status: 'scheduled' });
    wait(2 * HOUR - 1000);
    await deliver();
    expect(await notes('lead.call_reminder')).toEqual([]);
    wait(1000);
    await deliver();
    const reminders = await notes('lead.call_reminder');
    expect(reminders).toMatchObject([
      {
        membershipId: business.owner.membershipId,
        entityId: contactId,
        dedupeKey: `lead.call_reminder:${leadId}`,
      },
    ]);
    expect(JSON.stringify(reminders)).not.toContain(who.phone.slice(3));
    wait(48 * HOUR);
    await deliver();
    expect(await notes('lead.call_reminder')).toHaveLength(1);
  });

  it('is not reminded when somebody changed the status, or the contact is gone', async () => {
    const called = await lead(visitor(), []);
    const deleted = await lead(visitor(), []);
    await deliver();
    await db((d) =>
      d.contact.update({ where: { id: called.contactId }, data: { leadStatus: 'contacted' } }),
    );
    await db((d) =>
      d.contact.update({ where: { id: deleted.contactId }, data: { deletedAt: new Date() } }),
    );
    wait(3 * HOUR);
    await deliver();
    expect(await notes('lead.call_reminder')).toEqual([]);
  });

  /** Open every day from 10:00 to 19:00, India. */
  const openingHours = () =>
    db((d) =>
      d.businessBrain.updateMany({
        data: {
          fields: {
            'contact.openingHours': {
              value: {
                days: WEEKDAYS.map((day) => ({
                  day,
                  closed: false,
                  opens: '10:00',
                  closes: '19:00',
                })),
                note: null,
              },
              source: 'person',
              updatedAt: new Date().toISOString(),
              updatedByType: 'user',
              updatedByUserId: null,
            },
          },
        },
      }),
    );
  /** 23:00 in India; the reminder would come at 01:00. */
  const LATE = new Date('2027-01-04T17:30:00.000Z');

  it('is told of a lead at night at once, and reminded when the business opens', async () => {
    await openingHours();
    clock.now = LATE;
    await lead(visitor(), ['whatsapp']);
    await deliver();
    expect(await notes('lead.new')).toHaveLength(1);
    expect(whatsapp.sent).toHaveLength(1);
    wait(2 * HOUR);
    await deliver();
    expect(await notes('lead.call_reminder')).toEqual([]);
    const task = await db((d) =>
      d.scheduledTask.findFirstOrThrow({ where: { kind: 'lead.follow_up_reminder' } }),
    );
    expect(task).toMatchObject({
      status: 'scheduled',
      runAt: new Date('2027-01-05T04:30:00.000Z'),
    });
    clock.now = new Date('2027-01-05T04:30:00.000Z');
    await deliver();
    expect(await notes('lead.call_reminder')).toHaveLength(1);
  });

  it('is reminded at night when quiet hours are off, or nobody said when the business is open', async () => {
    clock.now = LATE;
    await lead(visitor(), []);
    await deliver();
    wait(2 * HOUR);
    await deliver();
    expect(await notes('lead.call_reminder')).toHaveLength(1);

    await openingHours();
    await setting(LEAD_QUIET_HOURS_SETTING, { enabled: false });
    await lead(visitor(), []);
    await deliver();
    wait(2 * HOUR);
    await deliver();
    expect(await notes('lead.call_reminder')).toHaveLength(2);
  });

  it('the hours are a setting; null turns the reminder off', async () => {
    await setting(LEAD_FOLLOW_UP_SETTING, { hours: null });
    await lead(visitor(), []);
    await deliver();
    expect(
      await db((d) => d.scheduledTask.count({ where: { kind: 'lead.follow_up_reminder' } })),
    ).toBe(0);
    expect(await notes('lead.new')).toHaveLength(1);
  });
});
