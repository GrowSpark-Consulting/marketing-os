/**
 * The coming modules' actions and "approve plans, not items" (D40) against the real PostgreSQL, with stand-ins for the
 * modules: 503 until connected, what waits, what is checked again on approve, and which items an approved plan covers.
 */
import { randomUUID } from 'node:crypto';
import {
  broadcastSummarySchema,
  MODULE_ACTION_TYPES,
  PLAN_ITEM_CHANGES,
  segmentRulesSchema,
  type PlanItemChange,
} from '@marketing-os/contracts';
import { AppError, ConflictError, getContext } from '@marketing-os/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createActionRegistry } from './actions.js';
import { createApprovals } from './approvals.js';
import type { PlanItem, PlanRef } from './approved-plans.js';
import { createGateway, type ExecuteRequest } from './gateway.js';
import { expireApproval } from './jobs/approval-expire.js';
import { moduleActions, type ActionModule, type BroadcastFacts } from './module-actions.js';
import { segments } from './segments/audience.js';
import { createSegments } from './segments/service.js';
import { AUTOPILOT_LIMITS_SETTING, MATERIAL_CHANGES_SETTING } from './settings.js';
import {
  activityOf,
  asAi,
  asPerson,
  asSystemTest,
  createTestBusiness,
  testDatabase,
  type Person,
} from './test/support.js';

const database = testDatabase();
afterAll(() => database.close());
const { platform } = database;

let businessId: string;
let people: Record<'owner' | 'admin' | 'editor' | 'viewer', Person>;
let elsewhere: { businessId: string; owner: Person };
let facts: BroadcastFacts;
let queued: string[] = [];
beforeAll(async () => {
  const business = await createTestBusiness(database, 'mods');
  businessId = business.businessId;
  people = {
    owner: business.owner,
    admin: await business.member('admin'),
    editor: await business.member('editor'),
    viewer: await business.member('viewer'),
  };
  elsewhere = await createTestBusiness(database, 'mods-other');
});
beforeEach(async () => {
  facts = {
    version: 1,
    title: 'January',
    summary: '',
    details: [],
    notReadyReason: null,
    cost: null,
    sendAt: null,
  };
  queued = [];
  await system(async () => {
    await getContext().db.businessSetting.deleteMany({});
    await getContext().db.business.updateMany({ data: { autonomyLevel: 'assist' } });
  });
});

/** The stand-in for every module: its records are in the first business only. */
const module: ActionModule<object, BroadcastFacts> = {
  facts: () => Promise.resolve(getContext().businessId === businessId ? facts : null),
  onQueued: (_tx, _input, jobId) => {
    queued.push(jobId);
    return Promise.resolve();
  },
};
const actions = createActionRegistry(
  moduleActions(Object.fromEntries(MODULE_ACTION_TYPES.map((type) => [type, module]))),
);
const gateway = createGateway({ platform, actions });
const approvals = createApprovals({ database, platform, actions });
type Role = keyof typeof people;
const as = <T>(role: Role, work: () => Promise<T>) =>
  asPerson(database, businessId, people[role], work);
const ai = <T>(work: () => Promise<T>) => asAi(database, businessId, people.owner, work);
const system = <T>(work: () => Promise<T>) => asSystemTest(database, businessId, work);
const set = (key: string, value: object) =>
  system(() => getContext().db.businessSetting.create({ data: { businessId, key, value } }));
const level = (autonomyLevel: 'manual' | 'autopilot') =>
  system(() => getContext().db.business.updateMany({ data: { autonomyLevel } }));
async function refused(work: Promise<unknown>, code: string, reason?: string) {
  const error: unknown = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof AppError)) throw new Error(`expected an AppError, got ${String(error)}`);
  expect(error.code, error.message).toBe(code);
  if (reason !== undefined) expect(error.details).toMatchObject({ reason });
}
async function waiting(work: Promise<{ outcome: string; approvalId?: string }>): Promise<string> {
  const result = await work;
  if (result.approvalId === undefined) throw new Error(`expected an approval: ${result.outcome}`);
  return result.approvalId;
}
const statusOf = async (id: string) => (await as('owner', () => approvals.get(id))).status;

const plan = (more: object = {}) => ({
  type: 'social.content_plan.approve',
  input: {
    planId: randomUUID(),
    version: 1,
    startsOn: '2027-01-01',
    endsOn: '2027-01-31',
    maxItems: 2,
    ...more,
  },
});
const post = (): ExecuteRequest => ({
  type: 'social.post.publish_live_change',
  input: { postId: randomUUID(), version: 1 },
});

describe('the actions', () => {
  it('answer 503 until their module is connected, 404 for a record of another business', async () => {
    const bare = createGateway({ platform, actions: createActionRegistry(moduleActions()) });
    await refused(
      as('owner', () => bare.execute(post())),
      'SERVICE_UNAVAILABLE',
    );
    await refused(
      asPerson(database, elsewhere.businessId, elsewhere.owner, () => gateway.execute(post())),
      'NOT_FOUND',
    );
    facts.notReadyReason = 'Add a picture first.';
    await refused(
      as('owner', () => gateway.execute(post())),
      'CONFLICT',
      'not_ready',
    );
    expect(queued).toEqual([]);
  });

  it('an Owner runs it, an Editor and the AI wait, a Viewer may not', async () => {
    expect(await as('owner', () => gateway.execute(post()))).toMatchObject({ outcome: 'queued' });
    const id = await waiting(as('editor', () => gateway.execute(post())));
    await waiting(ai(() => gateway.execute({ ...post(), reason: 'A wrong price' })));
    await refused(
      as('viewer', () => gateway.execute(post())),
      'FORBIDDEN',
    );
    await as('admin', () => approvals.approve(id));
    expect(queued).toEqual([expect.any(String), `action-${id}`]);
  });

  it('a record that changed cannot be asked for or approved: the approval is closed', async () => {
    const id = await waiting(as('editor', () => gateway.execute(post())));
    facts.version = 2;
    await refused(
      as('editor', () => gateway.execute(post())),
      'CONFLICT',
      'draft_changed',
    );
    const error = await as('owner', () => approvals.approve(id)).catch((e: unknown) => e);
    if (!(error instanceof ConflictError)) throw new Error('expected a 409');
    expect(error.message).toContain('This post changed');
    expect(error.details).toMatchObject({ reason: 'draft_changed', status: 'cancelled' });
    expect(await as('owner', () => approvals.get(id))).toMatchObject({
      status: 'cancelled',
      stale: true,
    });
    expect(queued).toEqual([]);
  });

  it('on Autopilot the AI also stays within the money limit', async () => {
    await level('autopilot');
    const change = () => ai(() => gateway.execute({ ...post(), reason: 'Better hour' }));
    await set(AUTOPILOT_LIMITS_SETTING, {
      allowLiveChanges: true,
      maxSpend: { amountMinor: 50_000, currency: 'INR' },
    });
    facts.cost = { amountMinor: 50_000, currency: 'INR' };
    expect(await change()).toMatchObject({ outcome: 'queued' });
    facts.cost = { amountMinor: 50_001, currency: 'INR' };
    await waiting(change());
  });
});

describe('a broadcast', () => {
  let segmentName: string;
  let snapshotId: string;
  beforeAll(async () => {
    segmentName = `All ${randomUUID().slice(0, 8)}`;
    snapshotId = await as('owner', async () => {
      for (const n of [1, 2]) {
        const contact = await getContext().db.contact.create({
          data: {
            businessId,
            name: `Person ${String(n)}`,
            phone: `+91985001000${String(n)}`,
            source: 'manual',
            createdByType: 'system',
          },
        });
        await getContext().db.contactConsent.create({
          data: {
            businessId,
            contactId: contact.id,
            channel: 'whatsapp',
            status: 'granted',
            source: 'manual',
            wording: 'Said so',
            recordedByType: 'system',
          },
        });
      }
      const { row } = await createSegments().create({
        name: segmentName,
        rules: segmentRulesSchema.parse({
          match: 'all',
          items: [{ field: 'source', op: 'is', values: ['manual'] }],
        }),
      });
      return (await segments.snapshot(getContext(), { segmentId: row.id, channel: 'whatsapp' })).id;
    });
  });
  beforeEach(() => {
    facts.cost = { amountMinor: 172, currency: 'INR' };
    facts.sendAt = new Date('2027-01-10T04:30:00.000Z');
  });
  const broadcastId = randomUUID();
  const send = (more: Partial<ExecuteRequest> = {}) =>
    gateway.execute({
      type: 'whatsapp.broadcast',
      input: { broadcastId, version: facts.version, snapshotId },
      reason: 'The offer',
      ...more,
    });
  /** The summary of the 409, checked against the contract. */
  async function toConfirm(role: 'owner' | 'admin', more: Partial<ExecuteRequest> = {}) {
    const error: unknown = await as(role, () => send(more)).catch((e: unknown) => e);
    if (!(error instanceof ConflictError)) throw new Error('expected a 409', { cause: error });
    expect(error.details).toMatchObject({ reason: 'confirmation_required' });
    return broadcastSummarySchema.parse((error.details as { summary: unknown }).summary);
  }

  it('an Owner and an Admin confirm what is sent, to whom, when and for how much; then it is queued', async () => {
    for (const role of ['owner', 'admin'] as const) {
      queued = [];
      const { version, ...summary } = await toConfirm(role);
      expect(summary).toEqual({
        action: 'whatsapp.broadcast',
        segmentName,
        recipients: 2,
        channel: 'whatsapp',
        estimatedCost: { amountMinor: 172, currency: 'INR' },
        sendAt: '2027-01-10T04:30:00.000Z',
      });
      // Not with a yes alone, nor with the version of something else.
      await toConfirm(role, { confirm: true });
      await toConfirm(role, { summaryVersion: version });
      await toConfirm(role, { confirm: true, summaryVersion: 'another' });
      expect(queued).toEqual([]);
      expect(await as(role, () => send({ confirm: true, summaryVersion: version }))).toMatchObject({
        outcome: 'queued',
        selfApproved: true,
        recipients: { allowed: 2 },
      });
      expect(queued).toHaveLength(1);
      expect((await activityOf(database, businessId)).at(-1)).toMatchObject({
        action: 'action.queued',
        actorUserId: people[role].userId,
        metadata: { confirmed: true, summaryVersion: version, recipientsAllowed: 2 },
      });
    }
  });

  it('asks again when the cost, the time or the broadcast changed; free and right away are said so', async () => {
    const { version } = await toConfirm('owner');
    const changes: (() => void)[] = [
      () => (facts.cost = { amountMinor: 173, currency: 'INR' }),
      () => (facts.sendAt = new Date('2027-01-10T05:30:00.000Z')),
      () => (facts.version = 2),
    ];
    let last = version;
    for (const change of changes) {
      change();
      const asked = await toConfirm('owner', { confirm: true, summaryVersion: last });
      expect(asked.version).not.toBe(last);
      last = asked.version;
    }
    Object.assign(facts, { cost: null, sendAt: null });
    expect(await toConfirm('owner')).toMatchObject({ estimatedCost: null, sendAt: null });
    expect(queued).toEqual([]);
  });

  it('an Editor and the AI wait in the inbox, also with a confirmation; the approver sees the cost', async () => {
    const { version } = await toConfirm('owner');
    const confirmed = { confirm: true, summaryVersion: version };
    const id = await waiting(as('editor', () => send(confirmed)));
    await waiting(ai(() => send(confirmed)));
    const { details } = await as('owner', () => approvals.get(id));
    expect(details).toContainEqual({ label: 'Will be sent to', value: '2 contacts' });
    expect(details).toContainEqual({ label: 'Estimated cost', value: '₹1.72' });
    // The approver decided on exactly that: no second question.
    await as('admin', () => approvals.approve(id));
    expect(queued).toEqual([`action-${id}`]);
  });

  it('on Autopilot the AI sends within its limits for people and money', async () => {
    await level('autopilot');
    const limit = async (maxPeopleReached: number, amountMinor: number) => {
      await system(() => getContext().db.businessSetting.deleteMany({}));
      await set(AUTOPILOT_LIMITS_SETTING, {
        maxPeopleReached,
        maxSpend: { amountMinor, currency: 'INR' },
      });
    };
    await waiting(ai(() => send()));
    await limit(1, 172);
    await waiting(ai(() => send()));
    await limit(2, 171);
    await waiting(ai(() => send()));
    await limit(2, 172);
    expect(await ai(() => send())).toMatchObject({ outcome: 'queued' });
    // It is the AI's level: an Editor still waits.
    await waiting(as('editor', () => send()));
  });
});

describe('approve plans, not items', () => {
  const day = (date: string) => new Date(`${date}T06:00:00.000Z`);
  const item = (more: Partial<PlanItem> = {}): PlanItem => ({
    itemId: randomUUID(),
    publishAt: day('2027-01-10'),
    changes: [],
    ...more,
  });
  const covers = (ref: PlanRef, asked: PlanItem, reserve = true) =>
    system(() => gateway.isCoveredByApprovedPlan(getContext(), ref, asked, { reserve }));
  const no = (reason: string) => ({ covered: false, reason });
  async function approved(more: object = {}): Promise<PlanRef> {
    const request = plan(more);
    await as('owner', () => gateway.execute(request));
    return { kind: 'social_content', planId: request.input.planId, version: request.input.version };
  }

  it('covers its items; the same item twice takes one place, one too many needs its own approval', async () => {
    const ref = await approved();
    const [first, second, third] = [item(), item(), item()];
    expect(await covers(ref, first)).toEqual({ covered: true });
    expect(await covers(ref, first)).toEqual({ covered: true });
    expect(await covers(ref, third, false)).toEqual({ covered: true });
    expect(await covers(ref, second)).toEqual({ covered: true });
    expect(await covers(ref, third)).toEqual(no('too_many_items'));
    expect(await covers(ref, first)).toEqual({ covered: true });
  });

  it('two items at the same moment cannot both take the last place', async () => {
    const ref = await approved({ maxItems: 1 });
    const answers = await Promise.all([1, 2, 3, 4].map(() => covers(ref, item())));
    expect(answers.filter(({ covered }) => covered)).toHaveLength(1);
  });

  it('a place is given back when the caller’s own transaction fails', async () => {
    const ref = await approved({ maxItems: 1 });
    await system(async () => {
      const ctx = getContext();
      await expect(
        ctx.db.$transaction(async (tx) => {
          expect(await gateway.isCoveredByApprovedPlan(ctx, ref, item(), { tx })).toEqual({
            covered: true,
          });
          throw new Error('queue down');
        }),
      ).rejects.toThrow('queue down');
    });
    expect(await covers(ref, item())).toEqual({ covered: true });
  });

  it('the first and last day count in the business’s timezone', async () => {
    const ref = await approved({ maxItems: 9 });
    // India is 5:30 ahead of UTC.
    for (const [at, covered] of [
      ['2026-12-31T18:29:00.000Z', false],
      ['2026-12-31T18:30:00.000Z', true],
      ['2027-01-31T18:29:00.000Z', true],
      ['2027-01-31T18:30:00.000Z', false],
    ] as const) {
      expect(await covers(ref, item({ publishAt: new Date(at) })), at).toEqual(
        covered ? { covered } : no('outside_dates'),
      );
    }
  });

  it('a typo or another hour is fine, a material change is not; what is material is a setting', async () => {
    const ref = await approved({ maxItems: 20 });
    const fine: PlanItemChange[] = ['typo_fixed', 'time_moved'];
    for (const change of PLAN_ITEM_CHANGES) {
      expect(await covers(ref, item({ changes: [change] })), change).toEqual(
        fine.includes(change) ? { covered: true } : no('content_changed'),
      );
    }
    const edited = item();
    expect(await covers(ref, edited)).toEqual({ covered: true });
    expect(await covers(ref, { ...edited, changes: ['typo_fixed', 'ai_regenerated'] })).toEqual(
      no('content_changed'),
    );
    await set(MATERIAL_CHANGES_SETTING, ['typo_fixed']);
    expect(await covers(ref, item({ changes: ['typo_fixed'] }))).toEqual(no('content_changed'));
    expect(await covers(ref, item({ changes: ['ai_regenerated'] }))).toEqual({ covered: true });
  });

  it('a changed plan must be approved again; then only the new approval counts', async () => {
    const ref = await approved({ maxItems: 1 });
    await covers(ref, item());
    expect(await covers({ ...ref, version: 2 }, item())).toEqual(no('plan_changed'));
    facts.version = 2;
    await approved({ planId: ref.planId, version: 2, maxItems: 1 });
    expect(await covers(ref, item())).toEqual(no('plan_changed'));
    expect(await covers({ ...ref, version: 2 }, item())).toEqual({ covered: true });
  });

  it('nothing is covered before the approval, for another kind of plan or for another business', async () => {
    const request = plan();
    const ref = { kind: 'social_content', planId: request.input.planId, version: 1 } as const;
    const id = await waiting(as('editor', () => gateway.execute(request)));
    expect(await covers(ref, item())).toEqual(no('plan_not_approved'));
    await as('admin', () => approvals.approve(id));
    expect(await covers(ref, item(), false)).toEqual({ covered: true });
    expect(await covers({ ...ref, kind: 'blog_topics' }, item())).toEqual(no('plan_not_approved'));
    expect(
      await asSystemTest(database, elsewhere.businessId, () =>
        gateway.isCoveredByApprovedPlan(getContext(), ref, item()),
      ),
    ).toEqual(no('plan_not_approved'));
    const entry = (await activityOf(database, businessId)).findLast(
      ({ action }) => action === 'plan.approved',
    );
    expect(entry).toMatchObject({
      actorUserId: people.admin.userId,
      entityId: ref.planId,
      metadata: { kind: 'social_content', version: 1, maxItems: 2, approvalId: id },
    });
  });

  it('the AI never approves a plan; on Manual it also asks for each item', async () => {
    const ref = await approved({ maxItems: 9 });
    const byAi = () => ai(() => gateway.isCoveredByApprovedPlan(getContext(), ref, item()));
    expect(await byAi()).toEqual({ covered: true });
    await level('manual');
    expect(await byAi()).toEqual(no('needs_approval'));
    expect(await covers(ref, item())).toEqual({ covered: true });
    await level('autopilot');
    await set(AUTOPILOT_LIMITS_SETTING, { allowLiveChanges: true });
    await waiting(ai(() => gateway.execute({ ...plan(), reason: 'The plan for January' })));
  });

  it('the same plan approved twice at once is in force once', async () => {
    const request = plan();
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => as('owner', () => gateway.execute(request))),
    );
    expect(results.some(({ status }) => status === 'fulfilled')).toBe(true);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(ConflictError);
    }
    const inForce = await system(() =>
      getContext().db.approvedPlan.count({
        where: { planId: request.input.planId, supersededAt: null },
      }),
    );
    expect(inForce).toBe(1);
  });
});

describe('one decision per approval', () => {
  it('approve, reject, cancel and expiry at the same moment: exactly one wins, the job runs at most once', async () => {
    for (let round = 0; round < 6; round += 1) {
      queued = [];
      const id = await waiting(as('editor', () => gateway.execute(post())));
      const later = new Date(Date.now() + 73 * 3_600_000);
      const results = await Promise.allSettled([
        as('owner', () => approvals.approve(id)),
        as('admin', () => approvals.approve(id)),
        as('admin', () => approvals.reject(id, 'No')),
        as('editor', () => approvals.cancel(id)),
        system(() => expireApproval(id, later)).then((outcome) => {
          if (outcome !== 'expired') throw new ConflictError('not the one');
        }),
      ]);
      expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(ConflictError);
      }
      const status = await statusOf(id);
      expect(status).not.toBe('pending');
      expect(queued).toEqual(status === 'approved' ? [`action-${id}`] : []);
      const jobs = await system(() =>
        getContext().db.outboxEvent.count({ where: { jobId: `action-${id}` } }),
      );
      expect(jobs).toBe(status === 'approved' ? 1 : 0);
    }
  });

  it('after 72 hours it can only be asked for again', async () => {
    const id = await waiting(as('editor', () => gateway.execute(post())));
    const hours = (n: number) => () => new Date(Date.now() + n * 3_600_000);
    const late = createApprovals({ database, platform, actions, now: hours(72.1) });
    await refused(
      as('owner', () => late.approve(id)),
      'CONFLICT',
      'approval_expired',
    );
    expect(await statusOf(id)).toBe('expired');
    const inTime = await waiting(as('editor', () => gateway.execute(post())));
    const soon = createApprovals({ database, platform, actions, now: hours(71.9) });
    expect((await as('owner', () => soon.approve(inTime))).status).toBe('approved');
  });
});
