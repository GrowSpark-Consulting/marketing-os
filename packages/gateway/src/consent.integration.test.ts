/**
 * Consent for messages (Week 2 plan day 11; rule approved 19 Dec 2026), against the real PostgreSQL:
 * - filterEligible: allowed only with an address for the channel and a latest record of `granted`;
 *   reasons not_found, no_phone, no_email, no_consent, withdrawn; order kept, duplicates dropped;
 *   another business's contacts are not found;
 * - the gateway goes on with the allowed contacts only (approval payload, details line, activity
 *   counts) and refuses (409 no_eligible_recipients) only when nobody is allowed;
 * - approve checks again (a withdrawal while it waits leaves that contact out; nobody left → 409
 *   action_no_longer_allowed), and the job checks once more right before sending.
 */
import type { ConsentChannel } from '@marketing-os/contracts';
import { AppError, getContext, noopErrorReporter } from '@marketing-os/core';
import { runJob } from '@marketing-os/queue';
import { afterAll, describe, expect, it } from 'vitest';
import { createActionRegistry } from './actions.js';
import { createApprovals } from './approvals.js';
import { contactConsent, exclusionCounts } from './consent.js';
import { createGateway } from './gateway.js';
import { testContactMessageHandler } from './jobs/test-contact-message.js';
import { testContactMessageAction } from './test-actions.js';
import {
  activityOf,
  asPerson,
  asSystemTest,
  createTestBusiness,
  silentLogger,
  testDatabase,
  type Person,
  type TestBusiness,
} from './test/support.js';

const database = testDatabase();
const actions = createActionRegistry([testContactMessageAction]);
const gateway = createGateway({ platform: database.platform, actions });
const approvals = createApprovals({ database, platform: database.platform, actions });

afterAll(() => database.close());

interface Team {
  business: TestBusiness;
  businessId: string;
  owner: Person;
  editor: Person;
}

async function team(label: string): Promise<Team> {
  const business = await createTestBusiness(database, label);
  return {
    business,
    businessId: business.businessId,
    owner: business.owner,
    editor: await business.member('editor'),
  };
}

const system = <T>(t: Team, fn: () => Promise<T>) => asSystemTest(database, t.businessId, fn);
const as = <T>(t: Team, person: Person, fn: () => Promise<T>) =>
  asPerson(database, t.businessId, person, fn);

let seq = 0;
async function contact(
  t: Team,
  address: { phone?: string; email?: string },
  options: { deleted?: boolean } = {},
): Promise<string> {
  seq += 1;
  return system(t, async () => {
    const row = await getContext().db.contact.create({
      data: {
        businessId: getContext().requireBusinessId(),
        name: `Contact ${String(seq)}`,
        phone: address.phone ?? null,
        email: address.email ?? null,
        source: 'manual',
        createdByType: 'system',
        deletedAt: options.deleted === true ? new Date() : null,
      },
      select: { id: true },
    });
    return row.id;
  });
}

async function consent(
  t: Team,
  contactId: string,
  channel: ConsentChannel,
  status: 'granted' | 'withdrawn',
  recordedAt: Date,
): Promise<void> {
  await system(t, () =>
    getContext().db.contactConsent.create({
      data: {
        businessId: getContext().requireBusinessId(),
        contactId,
        channel,
        status,
        source: 'manual',
        wording: 'Yes, you may message me.',
        recordedAt,
        recordedByType: 'system',
      },
    }),
  );
}

const T0 = new Date('2026-12-01T10:00:00.000Z');
const later = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected a failure');
}

/** A business with one contact per outcome on WhatsApp. */
async function fixture(label: string) {
  const t = await team(label);
  const allowed1 = await contact(t, { phone: '+919840011111' });
  await consent(t, allowed1, 'whatsapp', 'granted', T0);
  const allowed2 = await contact(t, { phone: '+919840022222', email: 'a2@example.com' });
  // Withdrawn, then granted again: the latest record wins.
  await consent(t, allowed2, 'whatsapp', 'withdrawn', T0);
  await consent(t, allowed2, 'whatsapp', 'granted', later(5));
  const withdrawn = await contact(t, { phone: '+919840033333' });
  await consent(t, withdrawn, 'whatsapp', 'granted', T0);
  await consent(t, withdrawn, 'whatsapp', 'withdrawn', later(5));
  const noConsent = await contact(t, { phone: '+919840044444' });
  // Email consent does not count for WhatsApp.
  await consent(t, noConsent, 'email', 'granted', T0);
  const noPhone = await contact(t, { email: 'np@example.com' });
  await consent(t, noPhone, 'whatsapp', 'granted', T0);
  const deleted = await contact(t, { phone: '+919840055555' }, { deleted: true });
  await consent(t, deleted, 'whatsapp', 'granted', T0);
  return { t, allowed1, allowed2, withdrawn, noConsent, noPhone, deleted };
}

describe('consent.filterEligible', () => {
  it('keeps only contacts with an address and a latest record of granted, with a reason for the rest', async () => {
    const f = await fixture('filter');
    const other = await fixture('filter-other');
    const missing = '01900000-0000-7000-8000-000000000000';
    const result = await system(f.t, () =>
      contactConsent.filterEligible(
        [
          f.noConsent,
          f.allowed1,
          f.withdrawn,
          f.allowed1,
          f.noPhone,
          f.deleted,
          other.t.businessId === f.t.businessId ? missing : other.allowed1,
          missing,
          'not-a-uuid',
          f.allowed2,
        ],
        'whatsapp',
      ),
    );
    expect(result.allowed).toEqual([f.allowed1, f.allowed2]);
    expect(result.excluded).toEqual([
      { contactId: f.noConsent, reason: 'no_consent' },
      { contactId: f.withdrawn, reason: 'withdrawn' },
      { contactId: f.noPhone, reason: 'no_phone' },
      { contactId: f.deleted, reason: 'not_found' },
      // Another business's contact is simply not found.
      { contactId: other.allowed1, reason: 'not_found' },
      { contactId: missing, reason: 'not_found' },
      { contactId: 'not-a-uuid', reason: 'not_found' },
    ]);
    expect(exclusionCounts(result)).toEqual({
      no_consent: 1,
      withdrawn: 1,
      no_phone: 1,
      not_found: 4,
    });
  });

  it('email needs an email address and email consent', async () => {
    const f = await fixture('filter-email');
    await consent(f.t, f.allowed2, 'email', 'granted', T0);
    const result = await system(f.t, () =>
      contactConsent.filterEligible([f.allowed1, f.allowed2, f.noPhone], 'email'),
    );
    expect(result.allowed).toEqual([f.allowed2]);
    expect(result.excluded).toEqual([
      { contactId: f.allowed1, reason: 'no_email' },
      { contactId: f.noPhone, reason: 'no_consent' },
    ]);
  });

  it('an empty list allows nobody', async () => {
    const t = await team('filter-empty');
    expect(await system(t, () => contactConsent.filterEligible([], 'whatsapp'))).toEqual({
      allowed: [],
      excluded: [],
    });
  });
});

describe('the gateway with an action that messages contacts', () => {
  it('goes on with the allowed contacts only; the approval and the log keep the counts', async () => {
    const f = await fixture('gw-partial');
    const contactIds = [f.allowed1, f.withdrawn, f.noConsent, f.allowed2, f.noPhone];
    const result = await as(f.t, f.t.editor, () =>
      gateway.execute({ type: 'test.contact_message', input: { channel: 'whatsapp', contactIds } }),
    );
    expect(result).toMatchObject({
      outcome: 'pending_approval',
      recipients: { allowed: 2, excluded: 3 },
    });
    if (result.outcome !== 'pending_approval') throw new Error('expected an approval');

    const approval = await system(f.t, () =>
      getContext().db.approval.findFirstOrThrow({ where: { id: result.approvalId } }),
    );
    // The stored input (what approve queues) holds the allowed contacts only.
    expect(approval.payload).toEqual({ channel: 'whatsapp', contactIds: [f.allowed1, f.allowed2] });
    expect(approval.title).toBe('Test message to 2 contacts');
    expect(approval.details).toContainEqual({
      label: 'Will be sent to',
      value: '2 contacts (3 left out: no consent or no address)',
    });
    const requested = (await activityOf(database, f.t.businessId)).find(
      (e) => e.action === 'approval.requested',
    );
    expect(requested?.metadata).toMatchObject({ recipientsAllowed: 2, recipientsExcluded: 3 });
    // Counts only: no contact IDs in the log.
    expect(JSON.stringify(requested?.metadata)).not.toContain(f.withdrawn);
  });

  it('an Owner’s own request runs at once with the allowed contacts; the job checks again before sending', async () => {
    const f = await fixture('gw-owner');
    const result = await as(f.t, f.t.owner, () =>
      gateway.execute({
        type: 'test.contact_message',
        input: { channel: 'whatsapp', contactIds: [f.allowed1, f.noConsent, f.allowed2] },
      }),
    );
    expect(result).toMatchObject({
      outcome: 'queued',
      selfApproved: true,
      recipients: { allowed: 2, excluded: 1 },
    });
    const queued = (await activityOf(database, f.t.businessId)).find(
      (e) => e.action === 'action.queued',
    );
    expect(queued?.metadata).toMatchObject({ recipientsAllowed: 2, recipientsExcluded: 1 });
    const event = await system(f.t, () =>
      getContext().db.outboxEvent.findFirstOrThrow({ where: { jobName: 'test.contact_message' } }),
    );
    expect(event.payload).toMatchObject({ contactIds: [f.allowed1, f.allowed2] });

    // Withdrawn after the job was queued: the job leaves that contact out.
    await consent(f.t, f.allowed2, 'whatsapp', 'withdrawn', later(30));
    const sent = await runJob(
      testContactMessageHandler,
      {
        id: event.jobId,
        name: event.jobName,
        data: event.payload,
        attemptsMade: 0,
        maxAttempts: 1,
      },
      { database, logger: silentLogger, errorReporter: noopErrorReporter },
    );
    expect(sent).toEqual({ sent: 1, skipped: 1 });
  });

  it('refuses with 409 no_eligible_recipients only when nobody may be messaged; the refusal is logged', async () => {
    const f = await fixture('gw-none');
    const error = await failure(
      as(f.t, f.t.editor, () =>
        gateway.execute({
          type: 'test.contact_message',
          input: { channel: 'whatsapp', contactIds: [f.withdrawn, f.noConsent, f.noPhone] },
        }),
      ),
    );
    expect(error.code).toBe('CONFLICT');
    expect(error.details).toEqual({
      reason: 'no_eligible_recipients',
      excluded: 3,
      excludedByReason: { withdrawn: 1, no_consent: 1, no_phone: 1 },
    });
    const log = await activityOf(database, f.t.businessId);
    expect(log.find((e) => e.action === 'action.refused')?.metadata).toMatchObject({
      actionType: 'test.contact_message',
      refusal: 'consent',
    });
    expect(log.some((e) => e.action === 'approval.requested')).toBe(false);
  });

  it('approve checks again: a withdrawal while it waits leaves that contact out of the job', async () => {
    const f = await fixture('gw-approve');
    const result = await as(f.t, f.t.editor, () =>
      gateway.execute({
        type: 'test.contact_message',
        input: { channel: 'whatsapp', contactIds: [f.allowed1, f.allowed2] },
      }),
    );
    if (result.outcome !== 'pending_approval') throw new Error('expected an approval');
    await consent(f.t, f.allowed1, 'whatsapp', 'withdrawn', later(60));

    expect((await as(f.t, f.t.owner, () => approvals.approve(result.approvalId))).status).toBe(
      'approved',
    );
    const event = await system(f.t, () =>
      getContext().db.outboxEvent.findFirstOrThrow({ where: { jobName: 'test.contact_message' } }),
    );
    expect(event.payload).toMatchObject({ contactIds: [f.allowed2] });
    const queued = (await activityOf(database, f.t.businessId)).find(
      (e) => e.action === 'action.queued',
    );
    expect(queued?.metadata).toMatchObject({ recipientsAllowed: 1, recipientsExcluded: 1 });
  });

  it('approve with nobody left → 409 action_no_longer_allowed; it stays pending', async () => {
    const f = await fixture('gw-approve-none');
    const result = await as(f.t, f.t.editor, () =>
      gateway.execute({
        type: 'test.contact_message',
        input: { channel: 'whatsapp', contactIds: [f.allowed1] },
      }),
    );
    if (result.outcome !== 'pending_approval') throw new Error('expected an approval');
    await consent(f.t, f.allowed1, 'whatsapp', 'withdrawn', later(60));
    const error = await failure(as(f.t, f.t.owner, () => approvals.approve(result.approvalId)));
    expect(error.code).toBe('CONFLICT');
    expect(error.details).toMatchObject({ reason: 'action_no_longer_allowed', status: 'pending' });
    const approval = await system(f.t, () =>
      getContext().db.approval.findFirstOrThrow({ where: { id: result.approvalId } }),
    );
    expect(approval.status).toBe('pending');
  });
});
