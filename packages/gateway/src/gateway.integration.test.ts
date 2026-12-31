/**
 * The action gateway and the Approvals inbox end to end, against the real PostgreSQL (Week 1 plan
 * day 6 "Done when"; V1 plan 9.7; D16):
 * - an Editor's fake broadcast becomes a pending approval: Owners and Admins are notified, its expiry
 *   and the approval email are in the outbox;
 * - an Admin approves it and the job runs exactly once, even with two clicks (one after the other,
 *   and at the same time); a Viewer cannot approve; the AI and the system never decide;
 * - an AI action without a reason is refused and logged; Manual, Assist and Autopilot (with and
 *   without limits); an Owner's own action runs self-approved;
 * - expiry (on approve, and by the delayed job), reject, cancel, and an action that is no longer
 *   allowed when approved;
 * - every step is in the activity log.
 */
import { randomUUID } from 'node:crypto';
import { AppError, getContext } from '@marketing-os/core';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createActionRegistry, defineAction } from './actions.js';
import { createApprovals } from './approvals.js';
import { createGateway } from './gateway.js';
import { approvalExpireHandler } from './jobs/approval-expire.js';
import { emailAlertHandler } from './jobs/email-alert.js';
import { testBroadcastHandler, testBroadcastJob } from './jobs/test-broadcast.js';
import { APPROVAL_EXPIRY_SETTING, AUTOPILOT_LIMITS_SETTING } from './settings.js';
import { defaultActionRegistry, testBroadcastAction } from './test-actions.js';
import {
  activityOf,
  asAi,
  asPerson,
  asSystemTest,
  createTestBusiness,
  outbox,
  testDatabase,
  type Person,
  type TestBusiness,
} from './test/support.js';

const database = testDatabase();
const clock = { now: new Date('2026-12-17T09:00:00.000Z') };
const now = () => clock.now;
const HOUR = 60 * 60 * 1000;

/** A switch for the `test.checked` action's own check (e.g. the AI allowance on approve). */
let checkRefuses = false;

const draftAction = defineAction({
  type: 'test.draft',
  permission: 'drafts.write',
  needsApproval: false,
  input: z.strictObject({ recipients: z.int().min(1) }),
  job: testBroadcastJob,
  toJobPayload: (input, base) => ({ ...base, recipients: input.recipients }),
  describe: () => ({ title: 'Draft', summary: 'A draft', details: [] }),
});
const spendAction = defineAction({
  type: 'test.spend',
  permission: 'drafts.write',
  needsApproval: true,
  input: z.strictObject({ amountMinor: z.int().min(0), currency: z.string() }),
  job: testBroadcastJob,
  toJobPayload: (_input, base) => ({ ...base, recipients: 1 }),
  describe: (input) => ({
    title: `Spend ${String(input.amountMinor)} ${input.currency}`,
    summary: 'A fake spend',
    details: [],
  }),
  limits: (input) => ({ spend: { amountMinor: input.amountMinor, currency: input.currency } }),
});
const ownerAction = defineAction({
  type: 'test.owner_only',
  permission: 'business.owner',
  needsApproval: true,
  input: z.strictObject({}),
  job: testBroadcastJob,
  toJobPayload: (_input, base) => ({ ...base, recipients: 1 }),
  describe: () => ({ title: 'Owner only', summary: 'An Owner-only action', details: [] }),
});
const checkedAction = defineAction({
  type: 'test.checked',
  permission: 'drafts.write',
  needsApproval: true,
  input: z.strictObject({}),
  job: testBroadcastJob,
  toJobPayload: (_input, base) => ({ ...base, recipients: 1 }),
  describe: () => ({ title: 'Checked', summary: 'An action with its own check', details: [] }),
  check: () => {
    if (checkRefuses) {
      return Promise.reject(new AppError('AI_ALLOWANCE_REACHED', 402, 'Allowance reached.'));
    }
    return Promise.resolve();
  },
  expiresInHours: 5,
});

/** Day 15: an action its caller applies itself after `authorize` (like scheduled_task.change). */
const authorizeOnlyAction = defineAction({
  type: 'test.authorize_only',
  permission: 'drafts.write',
  needsApproval: true,
  authorizeOnly: true,
  input: z.strictObject({ label: z.string().max(40) }),
  job: testBroadcastJob,
  toJobPayload: (_input, base) => ({ ...base, recipients: 1 }),
  describe: (input) => ({
    title: `Change ${input.label}`,
    summary: 'A change its caller applies',
    details: [],
  }),
});

const actions = createActionRegistry([
  testBroadcastAction,
  draftAction,
  spendAction,
  ownerAction,
  checkedAction,
  authorizeOnlyAction,
]);
const gateway = createGateway({ platform: database.platform, actions, now });
const approvals = createApprovals({ database, platform: database.platform, actions, now });
const mail = outbox(database);
const jobs = [
  testBroadcastHandler,
  approvalExpireHandler(now),
  emailAlertHandler({ email: mail.sender, webAppUrl: 'http://app.test' }),
];

afterAll(() => database.close());

interface Team {
  business: TestBusiness;
  businessId: string;
  owner: Person;
  admin: Person;
  editor: Person;
  viewer: Person;
}

async function team(label: string): Promise<Team> {
  const business = await createTestBusiness(database, label);
  return {
    business,
    businessId: business.businessId,
    owner: business.owner,
    admin: await business.member('admin'),
    editor: await business.member('editor'),
    viewer: await business.member('viewer'),
  };
}

const as = <T>(t: Team, person: Person, fn: () => Promise<T>) =>
  asPerson(database, t.businessId, person, fn);

/** The error a promise rejects with (fails the test if it resolves). */
async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected a failure');
}

async function expectAppError(
  promise: Promise<unknown>,
  code: string,
  details?: Record<string, unknown>,
): Promise<void> {
  const error = await failure(promise);
  expect(error.code, error.message).toBe(code);
  if (details !== undefined) expect(error.details).toMatchObject(details);
}

async function editorBroadcast(t: Team, recipients = 40): Promise<string> {
  const result = await as(t, t.editor, () =>
    gateway.execute({ type: 'test.broadcast', input: { recipients } }),
  );
  if (result.outcome !== 'pending_approval') throw new Error('expected an approval');
  return result.approvalId;
}

const system = <T>(t: Team, fn: () => Promise<T>) => asSystemTest(database, t.businessId, fn);

const outboxOf = (t: Team) =>
  system(t, () => getContext().db.outboxEvent.findMany({ orderBy: { id: 'asc' } }));

const notificationsOf = (t: Team, person: Person) =>
  system(t, () =>
    getContext().db.notification.findMany({
      where: { membershipId: person.membershipId },
      orderBy: { id: 'asc' },
    }),
  );

const approvalRow = (t: Team, id: string) =>
  system(t, () => getContext().db.approval.findFirstOrThrow({ where: { id } }));

async function setAutonomy(t: Team, level: 'manual' | 'assist' | 'autopilot'): Promise<void> {
  await system(t, () => getContext().db.business.updateMany({ data: { autonomyLevel: level } }));
}

async function setSetting(t: Team, key: string, value: unknown): Promise<void> {
  await system(t, () =>
    getContext().db.businessSetting.upsert({
      where: { businessId_key: { businessId: t.businessId, key } },
      create: { businessId: t.businessId, key, value: value as object },
      update: { value: value as object },
    }),
  );
}

async function actions_(t: Team): Promise<string[]> {
  return (await activityOf(database, t.businessId))
    .map((e) => e.action)
    .filter((a) => !a.startsWith('business.') && !a.startsWith('member.'));
}

describe('an Editor’s fake broadcast', () => {
  it('becomes a pending approval; Owners and Admins are notified; expiry and email are queued', async () => {
    const t = await team('flow');
    const coOwner = await t.business.member('owner', 'co-owner');
    const approvalId = await editorBroadcast(t);

    const row = await approvalRow(t, approvalId);
    expect(row).toMatchObject({
      status: 'pending',
      actionType: 'test.broadcast',
      title: 'Test broadcast to 40 people',
      payload: { recipients: 40 },
      details: [{ label: 'Recipients', value: '40' }],
      requestedByType: 'user',
      requestedByUserId: t.editor.userId,
      reason: null,
      jobId: null,
    });
    expect(row.expiresAt.getTime() - clock.now.getTime()).toBe(72 * HOUR);

    // In-app: every Owner and Admin, never the Editor or the Viewer.
    for (const person of [t.owner, coOwner, t.admin]) {
      const [n] = await notificationsOf(t, person);
      expect(n).toMatchObject({
        type: 'approval.requested',
        link: `/b/${t.businessId}/approvals?approvalId=${approvalId}`,
        entityType: 'approval',
        entityId: approvalId,
        readAt: null,
      });
    }
    expect(await notificationsOf(t, t.editor)).toEqual([]);
    expect(await notificationsOf(t, t.viewer)).toEqual([]);

    // The outbox: the expiry (delayed until expiresAt) and the approval email. No broadcast yet.
    const rows = await outboxOf(t);
    expect(rows.map((r) => r.jobName).sort()).toEqual(['approvals.expire', 'email.alert']);
    expect(rows.find((r) => r.jobName === 'approvals.expire')).toMatchObject({
      jobId: `approval-expire-${approvalId}`,
      runAt: row.expiresAt,
      payload: { approvalId },
    });
    expect(rows.find((r) => r.jobName === 'email.alert')?.payload).toMatchObject({
      alert: 'approvals_pending',
      entityId: approvalId,
    });

    // The email links into the app only, to every Owner and Admin.
    const before = mail.emails.length;
    await mail.deliver(t.businessId, jobs, now);
    const sent = mail.emails.slice(before);
    expect(new Set(sent.map((m) => m.to))).toEqual(
      new Set([t.owner.email, coOwner.email, t.admin.email]),
    );
    for (const message of sent) {
      expect(message.subject).toMatch(/^1 item needs your approval/);
      expect(message.text).toContain(`http://app.test/b/${t.businessId}/approvals`);
      expect(message.text).toMatch(/nothing can be approved by email/);
    }

    const log = (await activityOf(database, t.businessId)).filter(
      (e) => e.action === 'approval.requested',
    );
    expect(log).toEqual([
      expect.objectContaining({
        actorType: 'user',
        actorUserId: t.editor.userId,
        entityType: 'approval',
        entityId: approvalId,
        metadata: { actionType: 'test.broadcast', expiresAt: row.expiresAt.toISOString() },
      }),
    ]);
  });

  it('an Admin approves it and the job runs exactly once, even with a second click', async () => {
    const t = await team('approve');
    const approvalId = await editorBroadcast(t, 12);

    const approved = await as(t, t.admin, () => approvals.approve(approvalId, 'Looks good'));
    expect(approved).toMatchObject({
      status: 'approved',
      decidedBy: { userId: t.admin.userId, name: t.admin.name },
      decisionNote: 'Looks good',
      jobId: `action-${approvalId}`,
      requestedBy: { type: 'user', userId: t.editor.userId, name: t.editor.name },
    });
    await expectAppError(
      as(t, t.admin, () => approvals.approve(approvalId)),
      'CONFLICT',
      { reason: 'approval_not_pending', status: 'approved' },
    );
    await expectAppError(
      as(t, t.owner, () => approvals.reject(approvalId, 'Too late')),
      'CONFLICT',
      { reason: 'approval_not_pending', status: 'approved' },
    );

    const broadcasts = (await outboxOf(t)).filter((r) => r.jobName === 'test.broadcast');
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({
      jobId: `action-${approvalId}`,
      // The exact stored input, for the member who asked, with the approval's ID.
      payload: { recipients: 12, userId: t.editor.userId, approvalId },
    });

    await mail.deliver(t.businessId, jobs, now);
    await mail.deliver(t.businessId, jobs, now);
    const log = await activityOf(database, t.businessId);
    expect(log.filter((e) => e.action === 'test.broadcast.sent')).toHaveLength(1);
    expect(log.find((e) => e.action === 'approval.approved')).toMatchObject({
      actorUserId: t.admin.userId,
      reason: 'Looks good',
      metadata: { actionType: 'test.broadcast', jobId: `action-${approvalId}` },
    });

    // The Editor is told.
    const decided = (await notificationsOf(t, t.editor)).filter(
      (n) => n.type === 'approval.decided',
    );
    expect(decided).toHaveLength(1);
    expect(decided[0]?.title).toBe('Request approved');
  });

  it('two approve clicks at the same time queue the job once', async () => {
    const t = await team('double');
    const approvalId = await editorBroadcast(t);
    const results = await Promise.allSettled([
      as(t, t.admin, () => approvals.approve(approvalId)),
      as(t, t.owner, () => approvals.approve(approvalId)),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected?.reason).toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'approval_not_pending', status: 'approved' },
    });
    expect((await outboxOf(t)).filter((r) => r.jobName === 'test.broadcast')).toHaveLength(1);
    const log = await activityOf(database, t.businessId);
    expect(log.filter((e) => e.action === 'approval.approved')).toHaveLength(1);
  });

  it('a Viewer or an Editor cannot approve or reject; the AI and the system never decide', async () => {
    const t = await team('viewer');
    const approvalId = await editorBroadcast(t);
    for (const person of [t.viewer, t.editor]) {
      await expectAppError(
        as(t, person, () => approvals.approve(approvalId)),
        'FORBIDDEN',
        {
          reason: 'role_not_allowed',
        },
      );
      await expectAppError(
        as(t, person, () => approvals.reject(approvalId, 'No')),
        'FORBIDDEN',
      );
    }
    await expectAppError(
      asAi(database, t.businessId, t.owner, () => approvals.approve(approvalId)),
      'FORBIDDEN',
    );
    await expectAppError(
      system(t, () => approvals.approve(approvalId)),
      'FORBIDDEN',
    );
    await expectAppError(
      system(t, () => approvals.cancel(approvalId)),
      'FORBIDDEN',
    );
    expect((await approvalRow(t, approvalId)).status).toBe('pending');
  });

  it('a Viewer cannot request it at all; the refusal is logged', async () => {
    const t = await team('viewer-req');
    await expectAppError(
      as(t, t.viewer, () => gateway.execute({ type: 'test.broadcast', input: { recipients: 1 } })),
      'FORBIDDEN',
      { reason: 'role_not_allowed' },
    );
    await expectAppError(
      as(t, t.editor, () => gateway.execute({ type: 'test.unknown', input: {} })),
      'VALIDATION_ERROR',
      { reason: 'unknown_action' },
    );
    await expectAppError(
      as(t, t.editor, () => gateway.execute({ type: 'test.broadcast', input: { recipients: 0 } })),
      'VALIDATION_ERROR',
    );
    const refused = (await activityOf(database, t.businessId)).filter(
      (e) => e.action === 'action.refused',
    );
    expect(refused.map((e) => [e.actorUserId, e.metadata])).toEqual([
      [t.viewer.userId, { actionType: 'test.broadcast', refusal: 'role_not_allowed' }],
      [t.editor.userId, { actionType: 'test.unknown', refusal: 'unknown_action' }],
      [t.editor.userId, { actionType: 'test.broadcast', refusal: 'invalid_input' }],
    ]);
    expect(await system(t, () => getContext().db.approval.count())).toBe(0);
    expect(await outboxOf(t)).toEqual([]);
  });
});

describe('self-approval', () => {
  it('an Owner’s or Admin’s own approval-class action runs directly, logged as self-approved', async () => {
    const t = await team('self');
    for (const person of [t.owner, t.admin]) {
      const result = await as(t, person, () =>
        gateway.execute({ type: 'test.broadcast', input: { recipients: 3 }, reason: 'Launch' }),
      );
      expect(result).toMatchObject({ outcome: 'queued', selfApproved: true });
    }
    expect(await system(t, () => getContext().db.approval.count())).toBe(0);
    const queued = (await activityOf(database, t.businessId)).filter(
      (e) => e.action === 'action.queued',
    );
    expect(queued.map((e) => [e.actorUserId, e.reason, e.metadata])).toEqual([
      [t.owner.userId, 'Launch', { actionType: 'test.broadcast', selfApproved: true }],
      [t.admin.userId, 'Launch', { actionType: 'test.broadcast', selfApproved: true }],
    ]);
    expect((await outboxOf(t)).filter((r) => r.jobName === 'test.broadcast')).toHaveLength(2);
  });

  it('a draft action (not approval-class) runs for an Editor without approval', async () => {
    const t = await team('draft');
    const result = await as(t, t.editor, () =>
      gateway.execute({ type: 'test.draft', input: { recipients: 1 } }),
    );
    expect(result).toMatchObject({ outcome: 'queued', selfApproved: false });
  });
});

describe('the AI', () => {
  it('is refused without a reason, and the refusal is logged', async () => {
    const t = await team('ai-reason');
    for (const reason of [null, '   ']) {
      await expectAppError(
        asAi(database, t.businessId, t.owner, () =>
          gateway.execute({ type: 'test.draft', input: { recipients: 1 }, reason }),
        ),
        'VALIDATION_ERROR',
        { reason: 'ai_reason_required' },
      );
    }
    const refused = (await activityOf(database, t.businessId)).filter(
      (e) => e.action === 'action.refused',
    );
    expect(refused).toHaveLength(2);
    for (const entry of refused) {
      expect(entry).toMatchObject({
        actorType: 'ai',
        actorUserId: t.owner.userId,
        reason: 'No reason was given.',
        metadata: { actionType: 'test.draft', refusal: 'ai_reason_required' },
      });
    }
    expect(await outboxOf(t)).toEqual([]);
  });

  it('never acts without a member, nor for a role that lacks the permission', async () => {
    const t = await team('ai-member');
    const reason = 'Weekly offer';
    await expectAppError(
      asAi(database, t.businessId, undefined, () =>
        gateway.execute({ type: 'test.draft', input: { recipients: 1 }, reason }),
      ),
      'FORBIDDEN',
    );
    await expectAppError(
      asAi(database, t.businessId, t.viewer, () =>
        gateway.execute({ type: 'test.draft', input: { recipients: 1 }, reason }),
      ),
      'FORBIDDEN',
    );
    // Never an Owner-only action (connected accounts, deleting the business), even for an Owner.
    await expectAppError(
      asAi(database, t.businessId, t.owner, () =>
        gateway.execute({ type: 'test.owner_only', input: {}, reason }),
      ),
      'FORBIDDEN',
    );
    const refusals = (await activityOf(database, t.businessId))
      .filter((e) => e.action === 'action.refused')
      .map((e) => (e.metadata as { refusal: string }).refusal);
    expect(refusals).toEqual(['no_member', 'role_not_allowed', 'ai_owner_action']);
  });

  it('drafts run in every autonomy level', async () => {
    const t = await team('ai-draft');
    for (const level of ['manual', 'assist', 'autopilot'] as const) {
      await setAutonomy(t, level);
      const result = await asAi(database, t.businessId, t.editor, () =>
        gateway.execute({ type: 'test.draft', input: { recipients: 1 }, reason: 'Draft it' }),
      );
      expect(result.outcome, level).toBe('queued');
    }
  });

  it('Manual and Assist: an approval-class action waits for approval, with the reason', async () => {
    const t = await team('ai-assist');
    for (const level of ['manual', 'assist'] as const) {
      await setAutonomy(t, level);
      const result = await asAi(database, t.businessId, t.owner, () =>
        gateway.execute({
          type: 'test.broadcast',
          input: { recipients: 5 },
          reason: `Offer reminder (${level})`,
        }),
      );
      expect(result.outcome, level).toBe('pending_approval');
      if (result.outcome !== 'pending_approval') continue;
      expect(await approvalRow(t, result.approvalId)).toMatchObject({
        requestedByType: 'ai',
        requestedByUserId: t.owner.userId,
        reason: `Offer reminder (${level})`,
      });
    }
  });

  it('Autopilot runs only within the business limits; without limits it behaves like Assist', async () => {
    const t = await team('ai-autopilot');
    await setAutonomy(t, 'autopilot');
    const run = (type: string, input: unknown) =>
      asAi(database, t.businessId, t.editor, () =>
        gateway.execute({ type, input, reason: 'Autopilot test' }),
      );

    // No limits set.
    expect((await run('test.broadcast', { recipients: 5 })).outcome).toBe('pending_approval');

    await setSetting(t, AUTOPILOT_LIMITS_SETTING, {
      maxPeopleReached: 100,
      allowLiveChanges: true,
      maxSpend: { amountMinor: 50_000, currency: 'INR' },
    });
    const within = await run('test.broadcast', { recipients: 100 });
    expect(within).toMatchObject({ outcome: 'queued', selfApproved: false });
    expect((await run('test.broadcast', { recipients: 101 })).outcome).toBe('pending_approval');
    expect((await run('test.spend', { amountMinor: 50_000, currency: 'INR' })).outcome).toBe(
      'queued',
    );
    expect((await run('test.spend', { amountMinor: 50_001, currency: 'INR' })).outcome).toBe(
      'pending_approval',
    );
    // Another currency is never compared: approval.
    expect((await run('test.spend', { amountMinor: 1, currency: 'USD' })).outcome).toBe(
      'pending_approval',
    );

    // Live changes not allowed: approval.
    await setSetting(t, AUTOPILOT_LIMITS_SETTING, { maxPeopleReached: 100 });
    expect((await run('test.broadcast', { recipients: 1 })).outcome).toBe('pending_approval');
    // A malformed setting counts as not set.
    await setSetting(t, AUTOPILOT_LIMITS_SETTING, { maxPeopleReached: 'lots' });
    expect((await run('test.broadcast', { recipients: 1 })).outcome).toBe('pending_approval');

    const autopilot = (await activityOf(database, t.businessId)).filter(
      (e) => e.action === 'action.queued',
    );
    expect(autopilot).toHaveLength(2);
    for (const entry of autopilot) {
      expect(entry).toMatchObject({
        actorType: 'ai',
        reason: 'Autopilot test',
        metadata: { selfApproved: false, autopilot: true },
      });
    }
  });
});

describe('the system', () => {
  it('may request an approval-class action but never runs it directly', async () => {
    const t = await team('system');
    const result = await system(t, () =>
      gateway.execute({ type: 'test.broadcast', input: { recipients: 2 } }),
    );
    expect(result.outcome).toBe('pending_approval');
    if (result.outcome !== 'pending_approval') return;
    expect(await approvalRow(t, result.approvalId)).toMatchObject({
      requestedByType: 'system',
      requestedByUserId: null,
    });
    const view = await as(t, t.viewer, () => approvals.get(result.approvalId));
    expect(view.requestedBy).toEqual({ type: 'system', userId: null, name: null });
  });
});

describe('expiry', () => {
  it('approving after expiry → 409 approval_expired; the approval becomes expired', async () => {
    const t = await team('expired');
    const approvalId = await editorBroadcast(t);
    const start = clock.now;
    try {
      clock.now = new Date(start.getTime() + 72 * HOUR);
      await expectAppError(
        as(t, t.admin, () => approvals.approve(approvalId)),
        'CONFLICT',
        {
          reason: 'approval_expired',
          status: 'expired',
        },
      );
      expect(await approvalRow(t, approvalId)).toMatchObject({
        status: 'expired',
        decidedByUserId: null,
        jobId: null,
      });
      await expectAppError(
        as(t, t.admin, () => approvals.approve(approvalId)),
        'CONFLICT',
        {
          reason: 'approval_not_pending',
          status: 'expired',
        },
      );
      // The delayed expiry job later finds nothing to do; the email finds nothing to send.
      await mail.deliver(t.businessId, jobs, now);
    } finally {
      clock.now = start;
    }
    const log = await activityOf(database, t.businessId);
    expect(log.filter((e) => e.action === 'approval.expired')).toEqual([
      expect.objectContaining({ actorType: 'system', actorUserId: null, entityId: approvalId }),
    ]);
    expect((await outboxOf(t)).filter((r) => r.jobName === 'test.broadcast')).toEqual([]);
    const told = (await notificationsOf(t, t.editor)).map((n) => n.title);
    expect(told).toEqual(['Request expired']);
  });

  it('the delayed job expires a pending approval once it is due, not before', async () => {
    const t = await team('expire-job');
    const approvalId = await editorBroadcast(t);
    const start = clock.now;
    try {
      // Not due: the job waits in the outbox.
      await mail.deliver(t.businessId, jobs, now);
      expect((await approvalRow(t, approvalId)).status).toBe('pending');
      clock.now = new Date(start.getTime() + 72 * HOUR + 1000);
      await mail.deliver(t.businessId, jobs, now);
    } finally {
      clock.now = start;
    }
    expect(await approvalRow(t, approvalId)).toMatchObject({ status: 'expired' });
    const log = await activityOf(database, t.businessId);
    expect(log.filter((e) => e.action === 'approval.expired')).toHaveLength(1);
  });

  it('uses the action’s own expiry, overridden by the business setting', async () => {
    const t = await team('expiry-hours');
    const ask = async () => {
      const result = await as(t, t.editor, () =>
        gateway.execute({ type: 'test.checked', input: {} }),
      );
      if (result.outcome !== 'pending_approval') throw new Error('expected an approval');
      const row = await approvalRow(t, result.approvalId);
      return (row.expiresAt.getTime() - clock.now.getTime()) / HOUR;
    };
    expect(await ask()).toBe(5);
    await setSetting(t, APPROVAL_EXPIRY_SETTING, 1);
    expect(await ask()).toBe(1);
    await setSetting(t, APPROVAL_EXPIRY_SETTING, 5000); // outside 1–720: ignored
    expect(await ask()).toBe(5);
  });
});

describe('everything at the same moment (Week 10)', () => {
  it('approve, reject and cancel: one wins, and the job is queued only when it was the approval', async () => {
    const t = await team('races');
    for (let round = 0; round < 6; round += 1) {
      const approvalId = await editorBroadcast(t, 40 + round);
      const clicks = [
        () => as(t, t.admin, () => approvals.approve(approvalId)),
        () => as(t, t.owner, () => approvals.reject(approvalId, 'Not now')),
        () => as(t, t.editor, () => approvals.cancel(approvalId)),
      ];
      // Another one first in each round.
      const order = [...clicks.slice(round % 3), ...clicks.slice(0, round % 3)];
      const results = await Promise.allSettled(order.map((click) => click()));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results) {
        if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'CONFLICT' });
      }
      const row = await approvalRow(t, approvalId);
      expect(['approved', 'rejected', 'cancelled']).toContain(row.status);
      const queued = (await outboxOf(t)).filter(
        (e) =>
          e.jobName === 'test.broadcast' &&
          (e.payload as { recipients?: number }).recipients === 40 + round,
      );
      expect(queued).toHaveLength(row.status === 'approved' ? 1 : 0);
      const log = (await activityOf(database, t.businessId)).filter(
        (e) => e.entityId === approvalId && e.action !== 'approval.requested',
      );
      expect(log.map((e) => e.action)).toEqual([`approval.${row.status}`]);
    }
  });

  it('approve and the expiry job at its last second: expired once, never approved', async () => {
    const t = await team('race-expiry');
    const approvalId = await editorBroadcast(t);
    const start = clock.now;
    try {
      clock.now = new Date(start.getTime() + 72 * HOUR);
      const results = await Promise.allSettled([
        as(t, t.admin, () => approvals.approve(approvalId)),
        mail.deliver(t.businessId, jobs, now),
        as(t, t.owner, () => approvals.approve(approvalId)),
      ]);
      expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled', 'rejected']);
    } finally {
      clock.now = start;
    }
    expect((await approvalRow(t, approvalId)).status).toBe('expired');
    expect((await outboxOf(t)).filter((e) => e.jobName === 'test.broadcast')).toEqual([]);
    const log = await activityOf(database, t.businessId);
    expect(log.filter((e) => e.action === 'approval.expired')).toHaveLength(1);
  });
});

describe('reject and cancel', () => {
  it('reject records the note and tells the requester; nothing is queued', async () => {
    const t = await team('reject');
    const approvalId = await editorBroadcast(t);
    const rejected = await as(t, t.owner, () => approvals.reject(approvalId, 'Not this week'));
    expect(rejected).toMatchObject({
      status: 'rejected',
      decisionNote: 'Not this week',
      decidedBy: { userId: t.owner.userId },
      jobId: null,
    });
    await expectAppError(
      as(t, t.admin, () => approvals.approve(approvalId)),
      'CONFLICT',
      {
        reason: 'approval_not_pending',
        status: 'rejected',
      },
    );
    expect((await outboxOf(t)).filter((r) => r.jobName === 'test.broadcast')).toEqual([]);
    const [told] = await notificationsOf(t, t.editor);
    expect(told).toMatchObject({ title: 'Request rejected' });
    expect(told?.body).toContain('Not this week');
    expect(
      (await activityOf(database, t.businessId)).find((e) => e.action === 'approval.rejected'),
    ).toMatchObject({ actorUserId: t.owner.userId, reason: 'Not this week' });
  });

  it('the requester, an Owner or an Admin can cancel; another Editor or a Viewer cannot', async () => {
    const t = await team('cancel');
    const otherEditor = await t.business.member('editor', 'editor-2');
    const first = await editorBroadcast(t);
    await expectAppError(
      as(t, otherEditor, () => approvals.cancel(first)),
      'FORBIDDEN',
      {
        reason: 'role_not_allowed',
      },
    );
    await expectAppError(
      as(t, t.viewer, () => approvals.cancel(first)),
      'FORBIDDEN',
    );
    expect(await as(t, t.editor, () => approvals.cancel(first))).toMatchObject({
      status: 'cancelled',
      decidedBy: { userId: t.editor.userId },
    });
    await expectAppError(
      as(t, t.admin, () => approvals.cancel(first)),
      'CONFLICT',
      {
        reason: 'approval_not_pending',
        status: 'cancelled',
      },
    );

    const second = await editorBroadcast(t);
    expect(await as(t, t.admin, () => approvals.cancel(second))).toMatchObject({
      status: 'cancelled',
    });
    // The requester is told when someone else cancels, not when they cancel it themselves.
    expect((await notificationsOf(t, t.editor)).map((n) => n.title)).toEqual(['Request cancelled']);
    const log = (await activityOf(database, t.businessId)).filter(
      (e) => e.action === 'approval.cancelled',
    );
    expect(log.map((e) => e.actorUserId)).toEqual([t.editor.userId, t.admin.userId]);
  });

  it('another business’s approval is not found', async () => {
    const t = await team('iso-a');
    const other = await team('iso-b');
    const approvalId = await editorBroadcast(other);
    for (const call of [
      () => approvals.get(approvalId),
      () => approvals.approve(approvalId),
      () => approvals.reject(approvalId, 'x'),
      () => approvals.cancel(approvalId),
    ]) {
      await expectAppError(as(t, t.owner, call), 'NOT_FOUND');
    }
    await expectAppError(
      as(t, t.owner, () => approvals.get('not-a-uuid')),
      'NOT_FOUND',
    );
    await expectAppError(
      as(t, t.owner, () => approvals.get(randomUUID())),
      'NOT_FOUND',
    );
    expect((await approvalRow(other, approvalId)).status).toBe('pending');
  });
});

describe('approve checks the action again', () => {
  it('a requester who lost the role → 409 action_no_longer_allowed; it stays pending', async () => {
    const t = await team('recheck-role');
    const approvalId = await editorBroadcast(t);
    await system(t, () =>
      getContext().db.membership.updateMany({
        where: { id: t.editor.membershipId },
        data: { role: 'viewer' },
      }),
    );
    await expectAppError(
      as(t, t.admin, () => approvals.approve(approvalId)),
      'CONFLICT',
      {
        reason: 'action_no_longer_allowed',
        status: 'pending',
      },
    );
    expect((await approvalRow(t, approvalId)).status).toBe('pending');
    expect(
      (await activityOf(database, t.businessId)).find((e) => e.action === 'action.refused'),
    ).toMatchObject({
      actorUserId: t.admin.userId,
      metadata: { actionType: 'test.broadcast', refusal: 'role_not_allowed', approvalId },
    });
    // It can still be rejected with a note.
    expect(
      (await as(t, t.admin, () => approvals.reject(approvalId, 'Requester left'))).status,
    ).toBe('rejected');
  });

  it('a check that now refuses (e.g. the AI allowance) → 409 action_no_longer_allowed', async () => {
    const t = await team('recheck-check');
    const result = await as(t, t.editor, () =>
      gateway.execute({ type: 'test.checked', input: {} }),
    );
    if (result.outcome !== 'pending_approval') throw new Error('expected an approval');
    checkRefuses = true;
    try {
      await expectAppError(
        as(t, t.owner, () => approvals.approve(result.approvalId)),
        'CONFLICT',
        { reason: 'action_no_longer_allowed' },
      );
    } finally {
      checkRefuses = false;
    }
    expect((await as(t, t.owner, () => approvals.approve(result.approvalId))).status).toBe(
      'approved',
    );
  });
});

describe('lists and the activity trail', () => {
  it('lists pending first, then the rest, each newest first, across pages', async () => {
    const t = await team('list');
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push(await editorBroadcast(t, i + 1));
    const [a, b, c, d] = ids as [string, string, string, string];
    await as(t, t.admin, () => approvals.approve(a));
    await as(t, t.admin, () => approvals.reject(c, 'No'));

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await as(t, t.viewer, () =>
        approvals.list({ limit: 1, ...(cursor === undefined ? {} : { cursor }) }),
      );
      seen.push(...page.data.map((x) => x.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual([d, b, c, a]);

    const pending = await as(t, t.viewer, () => approvals.list({ limit: 10, status: 'pending' }));
    expect(pending.data.map((x) => x.id)).toEqual([d, b]);
    await expectAppError(
      as(t, t.viewer, () => approvals.list({ limit: 10, cursor: 'nonsense' })),
      'VALIDATION_ERROR',
    );
  });

  it('every step of a request and its approval is in the activity log, in order', async () => {
    const t = await team('trail');
    const approvalId = await editorBroadcast(t);
    await as(t, t.admin, () => approvals.approve(approvalId));
    await mail.deliver(t.businessId, jobs, now);
    expect(await actions_(t)).toEqual([
      'approval.requested',
      'approval.approved',
      'action.queued',
      'test.broadcast.sent',
    ]);
  });

  it('the default registry has the two test actions', () => {
    const registry = defaultActionRegistry({ admit: () => Promise.reject(new Error('unused')) });
    expect(registry.types().sort()).toEqual(['test.ai_generation', 'test.broadcast']);
    expect(registry.get('test.ai_generation')?.needsApproval).toBe(false);
    expect(registry.get('test.broadcast')).toMatchObject({
      needsApproval: true,
      permission: 'drafts.write',
    });
  });
});

describe('authorize (day 15): the same rules, applied by the caller', () => {
  const request = { type: 'test.authorize_only', input: { label: 'the post' } };

  it('an Owner or an Admin is allowed (self-approved); nothing is queued or requested', async () => {
    const t = await team('authorize-self');
    const before = (await outboxOf(t)).length;
    for (const person of [t.owner, t.admin]) {
      expect(await as(t, person, () => gateway.authorize(request))).toEqual({
        outcome: 'allowed',
        selfApproved: true,
        autopilot: false,
      });
    }
    expect(await outboxOf(t)).toHaveLength(before);
    expect(await system(t, () => getContext().db.approval.count())).toBe(0);
  });

  it('an Editor gets a pending approval, and the hook runs in its transaction', async () => {
    const t = await team('authorize-editor');
    let hooked: { id: string; seen: boolean } | undefined;
    const result = await as(t, t.editor, () =>
      gateway.authorize(request, {
        onApprovalRequested: async (tx, approvalId) => {
          const row = await tx.approval.findFirst({ where: { id: approvalId } });
          hooked = { id: approvalId, seen: row?.status === 'pending' };
        },
      }),
    );
    if (result.outcome !== 'pending_approval') throw new Error('expected an approval');
    expect(hooked).toEqual({ id: result.approvalId, seen: true });
    expect(await approvalRow(t, result.approvalId)).toMatchObject({
      actionType: 'test.authorize_only',
      status: 'pending',
      title: 'Change the post',
    });
    expect(await notificationsOf(t, t.owner)).toHaveLength(1);
  });

  it('a hook that throws rolls the approval back: nothing requested, nobody notified', async () => {
    const t = await team('authorize-rollback');
    await expectAppError(
      as(t, t.editor, () =>
        gateway.authorize(request, {
          onApprovalRequested: () => Promise.reject(new AppError('CONFLICT', 409, 'Busy.')),
        }),
      ),
      'CONFLICT',
    );
    expect(await system(t, () => getContext().db.approval.count())).toBe(0);
    expect(await notificationsOf(t, t.owner)).toEqual([]);
  });

  it('a Viewer is refused; execute refuses an authorize-only action (logged)', async () => {
    const t = await team('authorize-refused');
    await expectAppError(
      as(t, t.viewer, () => gateway.authorize(request)),
      'FORBIDDEN',
    );
    await expectAppError(
      as(t, t.owner, () => gateway.execute(request)),
      'VALIDATION_ERROR',
    );
    expect(await actions_(t)).toEqual(['action.refused', 'action.refused']);
    expect(await outboxOf(t)).toEqual([]);
  });
});
