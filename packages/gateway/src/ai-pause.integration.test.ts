/**
 * The Owner's AI switch, the notification types of broadcasts and plans, and each member's email choices (D41), against the
 * real PostgreSQL and the real AI layer with the fake provider.
 */
import { randomUUID } from 'node:crypto';
import {
  createAi,
  createFakeProvider,
  OWNER_PAUSE_KEEPS_RUNNING_SETTING,
  OWNER_PAUSE_SETTING,
  readKeepsRunning,
} from '@marketing-os/ai';
import {
  aiPausedByOwnerDetailsSchema,
  notificationPreferencesSchema,
} from '@marketing-os/contracts';
import { AppError, getContext, noopErrorReporter } from '@marketing-os/core';
import { defineJob, jobPayloadBaseSchema, jobType } from '@marketing-os/queue';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createActionRegistry, defineAction } from './actions.js';
import { getAiPause, setAiPause } from './ai-pause.js';
import { createApprovals } from './approvals.js';
import { createGateway } from './gateway.js';
import { EMAIL_ALERTS_SETTING, emailAlertHandler } from './jobs/email-alert.js';
import { moduleActions, type ActionModule } from './module-actions.js';
import {
  getNotificationPreferences,
  updateNotificationPreferences,
} from './notification-preferences.js';
import { notifyFailure } from './notify-failure.js';
import {
  activityOf,
  asAi,
  asPerson,
  asSystemTest,
  createTestBusiness,
  outbox,
  silentLogger,
  testDatabase,
  type Person,
} from './test/support.js';

const database = testDatabase();
afterAll(() => database.close());
/** The real settings, except those a test replaces. */
let replaced: Record<string, unknown> = {};
const platform = {
  ...database.platform,
  getSetting: (key: string) =>
    key in replaced ? Promise.resolve(replaced[key]) : database.platform.getSetting(key),
};
const ai = createAi({
  database: { platform, aiUsage: database.aiUsage },
  provider: createFakeProvider(),
  logger: silentLogger,
  errorReporter: noopErrorReporter,
  cacheMs: 0,
});
const deps = { platform, ai };

type Role = 'owner' | 'admin' | 'editor' | 'viewer';
let businessId: string;
let people: Record<Role, Person>;
let other: { businessId: string; owner: Person };
beforeAll(async () => {
  const business = await createTestBusiness(database, 'pause');
  businessId = business.businessId;
  people = {
    owner: business.owner,
    admin: await business.member('admin'),
    editor: await business.member('editor'),
    viewer: await business.member('viewer'),
  };
  other = await createTestBusiness(database, 'pause-other');
});
beforeEach(async () => {
  replaced = { 'ai.paused': null };
  await system(async () => {
    await getContext().db.businessSetting.deleteMany({});
    await getContext().db.notificationPreference.deleteMany({});
    await getContext().db.notification.deleteMany({});
  });
});
const as = <T>(role: Role, work: () => Promise<T>) =>
  asPerson(database, businessId, people[role], work);
const system = <T>(work: () => Promise<T>) => asSystemTest(database, businessId, work);
const byAi = <T>(work: () => Promise<T>) => asAi(database, businessId, people.owner, work);
const pause = () => as('owner', () => setAiPause(deps, true));
const resume = () => as('owner', () => setAiPause(deps, false));
async function refusal(work: Promise<unknown>): Promise<AppError> {
  const error: unknown = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof AppError)) throw new Error(`expected an AppError, got ${String(error)}`);
  return error;
}
const logged = async (action: string) =>
  (await activityOf(database, businessId)).filter((entry) => entry.action === action);

describe('the switch', () => {
  it('an Owner pauses and resumes; both are logged once, whatever is clicked twice', async () => {
    expect(await as('viewer', () => getAiPause(deps))).toEqual({
      pausedByOwner: null,
      pausedByPlatform: false,
      keepsRunning: [
        'Instant replies to new leads, with an approved template',
        'Automations that are already on',
      ],
    });
    const results = await Promise.all([pause(), pause(), pause()]);
    for (const { pausedByOwner } of results) {
      expect(pausedByOwner?.by).toEqual({
        userId: people.owner.userId,
        name: people.owner.name,
      });
    }
    expect(await logged('ai.paused_by_owner')).toHaveLength(1);
    expect((await resume()).pausedByOwner).toBeNull();
    await resume();
    expect(await logged('ai.resumed_by_owner')).toHaveLength(1);
    const jobs = await system(() =>
      getContext().db.outboxEvent.count({ where: { jobName: 'brain.changed' } }),
    );
    expect(jobs).toBe(1);
  });

  it('nobody else can, not even the AI for the Owner', async () => {
    for (const role of ['admin', 'editor', 'viewer'] as const) {
      expect((await refusal(as(role, () => setAiPause(deps, true)))).code).toBe('FORBIDDEN');
    }
    await pause();
    expect((await refusal(byAi(() => setAiPause(deps, false)))).code).toBe('FORBIDDEN');
    expect((await as('admin', () => getAiPause(deps))).pausedByOwner).not.toBeNull();
  });

  it('stops every AI task but the listed ones, at the click and in the queue', async () => {
    const write = () => ai.generateText('content.everyday', { input: 'Hello' });
    const reply = () => ai.generateText('leads.instant_reply', { input: 'Hello' });
    await as('editor', write);
    await pause();
    const attempts = [
      () => as('editor', write),
      () => as('owner', () => ai.admit({ task: 'content.everyday' })),
      () => system(write),
      () => byAi(write),
    ];
    for (const attempt of attempts) {
      const error = await refusal(attempt());
      // A 4xx: the queue does not repeat the job (define-job.ts).
      expect([error.code, error.status]).toEqual(['CONFLICT', 409]);
      expect(aiPausedByOwnerDetailsSchema.parse(error.details)).toBeTruthy();
    }
    expect((await system(reply)).text).not.toBe('');
    expect(await as('viewer', () => ai.usage())).toMatchObject({
      aiPaused: false,
      aiPausedByOwner: true,
    });
    // Another business goes on.
    await asPerson(database, other.businessId, other.owner, write);
    await resume();
    await as('editor', write);
  });

  it('is separate from our own pause; both are shown, and each ends alone', async () => {
    await pause();
    replaced['ai.paused'] = { since: new Date().toISOString() };
    expect(await as('owner', () => getAiPause(deps))).toMatchObject({
      pausedByOwner: { by: { userId: people.owner.userId } },
      pausedByPlatform: true,
    });
    const task = () => system(() => ai.generateText('leads.instant_reply', { input: 'x' }));
    expect((await refusal(task())).details).toMatchObject({ reason: 'ai_paused' });
    expect(await resume()).toMatchObject({ pausedByOwner: null, pausedByPlatform: true });
    expect((await refusal(task())).details).toMatchObject({ reason: 'ai_paused' });
  });

  it('when the list or the switch itself cannot be read, AI stays off', async () => {
    replaced[OWNER_PAUSE_KEEPS_RUNNING_SETTING] = 'nonsense';
    expect(await readKeepsRunning(platform)).toEqual([]);
    await system(() =>
      getContext().db.businessSetting.create({
        data: { businessId, key: OWNER_PAUSE_SETTING, value: 'broken' },
      }),
    );
    expect((await as('owner', () => getAiPause(deps))).pausedByOwner).toMatchObject({ by: null });
    const error = await refusal(
      system(() => ai.generateText('leads.instant_reply', { input: 'x' })),
    );
    expect(error.details).toMatchObject({ reason: 'ai_paused_by_owner' });
  });
});

/** Two actions of the AI: one on the list of what goes on, one not. */
const job = jobType({
  name: 'test.pause',
  queue: 'default',
  actor: 'ai',
  schema: jobPayloadBaseSchema,
});
const action = (type: string) =>
  defineAction({
    type,
    permission: 'drafts.write',
    needsApproval: false,
    input: jobPayloadBaseSchema.pick({}).loose(),
    job,
    toJobPayload: (_input, base) => base,
    describe: () => ({ title: 'Test', summary: '', details: [] }),
  });
const plan: ActionModule<object> = {
  facts: () =>
    Promise.resolve({ version: 1, title: 'March', summary: '', details: [], notReadyReason: null }),
};
const actions = createActionRegistry([
  action('automation.run'),
  action('drafts.save'),
  ...moduleActions({ 'social.content_plan.approve': plan }),
]);
const gateway = createGateway({ platform, actions });
const approvals = createApprovals({ database, platform, actions });

describe('the gateway while AI is paused', () => {
  it('refuses what the AI asks for except the list, and lets people go on', async () => {
    const ask = (type: string) => () => gateway.execute({ type, input: {}, reason: 'Because' });
    await byAi(ask('drafts.save'));
    await pause();
    const error = await refusal(byAi(ask('drafts.save')));
    expect(error.details).toMatchObject({ reason: 'ai_paused_by_owner' });
    expect((await logged('action.refused')).at(-1)).toMatchObject({
      actorType: 'ai',
      metadata: { actionType: 'drafts.save', refusal: 'ai_paused_by_owner' },
    });
    expect(await byAi(ask('automation.run'))).toMatchObject({ outcome: 'queued' });
    expect(await as('editor', ask('drafts.save'))).toMatchObject({ outcome: 'queued' });
  });
});

describe('notifications and emails', () => {
  const mail = outbox(database);
  const jobs = [
    emailAlertHandler({ email: mail.sender, webAppUrl: 'http://app.test' }),
    defineJob(job, () => Promise.resolve()),
  ];
  async function emails(): Promise<string[]> {
    const before = mail.emails.length;
    await mail.deliver(businessId, jobs);
    return mail.emails
      .slice(before)
      .map(({ to }) => to)
      .sort();
  }
  const typesOf = async (role: Role) =>
    (
      await system(() =>
        getContext().db.notification.findMany({
          where: { membershipId: people[role].membershipId },
          orderBy: { id: 'asc' },
        }),
      )
    ).map(({ type }) => type);
  const askForPlan = () =>
    as('editor', () =>
      gateway.execute({
        type: 'social.content_plan.approve',
        input: {
          planId: randomUUID(),
          version: 1,
          startsOn: '2027-03-01',
          endsOn: '2027-03-31',
          maxItems: 12,
        },
      }),
    );
  const fail = () =>
    system(() =>
      getContext().db.$transaction((tx) =>
        notifyFailure(tx, {
          type: 'broadcast.failed',
          title: 'A broadcast could not be sent',
          body: 'WhatsApp did not accept the template.',
          path: '/broadcasts/1',
          entity: { type: 'broadcast', id: randomUUID() },
          requestedByUserId: people.editor.userId,
        }),
      ),
    );

  it('an approved plan has its own type', async () => {
    const asked = await askForPlan();
    if (asked.outcome !== 'pending_approval') throw new Error('expected an approval');
    await as('admin', () => approvals.approve(asked.approvalId));
    expect(await typesOf('editor')).toEqual(['plan.approved']);
    expect(await typesOf('owner')).toEqual(['approval.requested']);
    await mail.deliver(businessId, jobs).catch(() => undefined);
  });

  it('approval emails are on until a member turns their own off', async () => {
    const mine = await as('owner', getNotificationPreferences);
    expect(notificationPreferencesSchema.parse(mine)).toEqual({
      email: { approvalsPending: true, failures: false },
    });
    await askForPlan();
    expect(await emails()).toEqual([people.admin.email, people.owner.email].sort());
    await as('owner', () => updateNotificationPreferences({ email: { approvalsPending: false } }));
    expect(await as('admin', getNotificationPreferences)).toEqual(mine);
    await askForPlan();
    expect(await emails()).toEqual([people.admin.email]);
    await as('owner', () => updateNotificationPreferences({ email: { approvalsPending: true } }));
    await system(() =>
      getContext().db.businessSetting.create({
        data: { businessId, key: EMAIL_ALERTS_SETTING, value: false },
      }),
    );
    await askForPlan();
    expect(await emails()).toEqual([]);
  });

  it('a failure tells Owners, Admins and who asked; the email goes to those who chose it, and only links', async () => {
    await fail();
    expect(await emails()).toEqual([]);
    for (const role of ['owner', 'admin', 'editor'] as const) {
      expect(await typesOf(role)).toEqual(['broadcast.failed']);
    }
    expect(await typesOf('viewer')).toEqual([]);
    for (const role of ['editor', 'viewer'] as const) {
      await as(role, () => updateNotificationPreferences({ email: { failures: true } }));
    }
    await fail();
    expect(await emails()).toEqual([people.editor.email]);
    expect(mail.emails.at(-1)?.text).toContain(`http://app.test/b/${businessId}/broadcasts/1`);
  });
});
