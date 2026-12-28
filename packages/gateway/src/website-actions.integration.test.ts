/**
 * The website's two actions (V1 plan 9.7; D33) against the real PostgreSQL, with a stand-in for the website
 * module: who may, what waits in the inbox for each role and for the AI, what is checked again on approve, and that
 * the module's own handler gets the job.
 */
import { randomUUID } from 'node:crypto';
import { AppError, getContext } from '@marketing-os/core';
import { defineJob } from '@marketing-os/queue';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createActionRegistry } from './actions.js';
import { createApprovals } from './approvals.js';
import { createGateway } from './gateway.js';
import { approvalExpireHandler } from './jobs/approval-expire.js';
import { emailAlertHandler } from './jobs/email-alert.js';
import { AUTOPILOT_LIMITS_SETTING } from './settings.js';
import {
  activityOf,
  asAi,
  asPerson,
  asSystemTest,
  createTestBusiness,
  outbox,
  testDatabase,
  type Person,
} from './test/support.js';
import {
  sitePublishJob,
  websiteActions,
  type DomainGoLiveFacts,
  type SitePublishFacts,
  type WebsiteAction,
  type WebsiteModule,
} from './website-actions.js';

const database = testDatabase();
const siteId = randomUUID();
const domainId = randomUUID();
const versionId = randomUUID();
let businessId: string;
let people: Record<'owner' | 'admin' | 'editor' | 'viewer', Person>;

/** What the website module knows, changed by the tests; its records belong to `businessId` alone. */
let site: SitePublishFacts;
let domain: DomainGoLiveFacts;
let calls: { hook: 'requested' | 'queued'; action: WebsiteAction; id: string }[] = [];
const mine = <T>(facts: T): Promise<T | null> =>
  Promise.resolve(getContext().requireBusinessId() === businessId ? facts : null);
const website: WebsiteModule = {
  sitePublishFacts: (input) =>
    input.siteId !== siteId
      ? Promise.resolve(null)
      : mine({ ...site, rollbackToNumber: input.rollbackToVersionId === versionId ? 3 : null }),
  domainGoLiveFacts: (input) =>
    input.domainId === domainId ? mine(domain) : Promise.resolve(null),
  onApprovalRequested: (_tx, action, { approvalId }) => {
    calls.push({ hook: 'requested', action, id: approvalId });
    return Promise.resolve();
  },
  onQueued: (_tx, action, jobId) => {
    calls.push({ hook: 'queued', action, id: jobId });
    return Promise.resolve();
  },
};
const actions = createActionRegistry(websiteActions(website));
const gateway = createGateway({ actions });
const approvals = createApprovals({ database, actions });

beforeAll(async () => {
  const business = await createTestBusiness(database, 'site');
  businessId = business.businessId;
  people = {
    owner: business.owner,
    admin: await business.member('admin'),
    editor: await business.member('editor'),
    viewer: await business.member('viewer'),
  };
});
beforeEach(() => {
  site = { siteName: 'Sunrise Dental', publishedBefore: true, draftVersion: 7 };
  domain = {
    domain: 'sunrise.example.com',
    siteName: 'Sunrise Dental',
    modeLabel: 'We host the whole website',
    originAddress: null,
    sitePublished: true,
    notReadyReason: null,
  };
  calls = [];
});
afterAll(() => database.close());

type Role = keyof typeof people;
const PUBLISH = { type: 'site.publish', input: { siteId, draftVersion: 7 } };
const GO_LIVE = { type: 'domain.go_live', input: { domainId } };
const as = <T>(role: Role, work: () => Promise<T>) =>
  asPerson(database, businessId, people[role], work);
const ask = (role: Role, request: { type: string; input: unknown }) =>
  as(role, () => gateway.execute(request));
const system = <T>(work: () => Promise<T>) => asSystemTest(database, businessId, work);
const jobsOf = (jobName: string) =>
  system(() => getContext().db.outboxEvent.findMany({ where: { jobName } }));
async function waiting(role: Role, request: { type: string; input: unknown }): Promise<string> {
  const result = await ask(role, request);
  if (result.outcome !== 'pending_approval') throw new Error(`expected an approval: ${role}`);
  return result.approvalId;
}
async function refused(work: Promise<unknown>, code: string, reason?: string) {
  const error: unknown = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof AppError)) throw new Error('expected an AppError');
  expect(error.code, error.message).toBe(code);
  if (reason !== undefined) expect(error.details).toMatchObject({ reason });
}

describe('site.publish', () => {
  it.each(['owner', 'admin', 'editor'] as const)(
    'the first publish waits in the inbox, also for an %s',
    async (role) => {
      site.publishedBefore = false;
      const before = (await jobsOf('site.publish')).length;
      const id = await waiting(role, PUBLISH);
      expect(calls).toEqual([{ hook: 'requested', action: PUBLISH, id }]);
      expect(await jobsOf('site.publish')).toHaveLength(before);
      const approval = await as('owner', () => approvals.get(id));
      expect(approval).toMatchObject({ actionType: 'site.publish', status: 'pending' });
      expect(approval.details).toContainEqual({ label: 'First publish', value: 'Yes' });
      await refused(
        as('editor', () => approvals.approve(id)),
        'FORBIDDEN',
      );
      // Whoever may decide, may decide on their own request.
      const approver = role === 'editor' ? 'admin' : role;
      const done = await as(approver, () => approvals.approve(id));
      expect(done).toMatchObject({ status: 'approved', jobId: `action-${id}` });
      expect(await jobsOf('site.publish')).toHaveLength(before + 1);
      expect(calls.at(-1)).toMatchObject({ hook: 'queued', id: `action-${id}` });
    },
  );

  it('later: Owner and Admin at once, an Editor waits, a Viewer may not', async () => {
    for (const role of ['owner', 'admin'] as const) {
      expect(await ask(role, PUBLISH)).toMatchObject({ outcome: 'queued', selfApproved: true });
    }
    await waiting('editor', PUBLISH);
    await refused(ask('viewer', PUBLISH), 'FORBIDDEN', 'role_not_allowed');
  });

  it('the AI always waits, also on Autopilot with live changes allowed, and needs a reason', async () => {
    await system(async () => {
      const { db } = getContext();
      await db.business.updateMany({ data: { autonomyLevel: 'autopilot' } });
      const value = { allowLiveChanges: true };
      await db.businessSetting.create({
        data: { businessId, key: AUTOPILOT_LIMITS_SETTING, value },
      });
    });
    const ai = (reason?: string) =>
      asAi(database, businessId, people.owner, () =>
        gateway.execute({ ...PUBLISH, ...(reason === undefined ? {} : { reason }) }),
      );
    await refused(ai(), 'VALIDATION_ERROR', 'ai_reason_required');
    expect(await ai('New opening hours.')).toMatchObject({ outcome: 'pending_approval' });
  });

  it('publishes the draft that was on the screen, and no other, also on approve', async () => {
    await refused(
      ask('owner', { ...PUBLISH, input: { siteId, draftVersion: 6 } }),
      'CONFLICT',
      'draft_changed',
    );
    const id = await waiting('editor', PUBLISH);
    site.draftVersion = 8;
    const approve = as('owner', () => approvals.approve(id));
    await expect(approve).rejects.toThrow('This website changed');
    expect(await as('owner', () => approvals.get(id))).toMatchObject({
      status: 'cancelled',
      stale: true,
    });
    const told = await system(() =>
      getContext().db.notification.findFirst({
        where: { membershipId: people.editor.membershipId, entityId: id },
      }),
    );
    expect(told?.body).toContain('Check the website');
  });

  it('goes back to an earlier version by the same rules; one of the two must be named', async () => {
    const back = { type: 'site.publish', input: { siteId, rollbackToVersionId: versionId } };
    expect(await ask('admin', back)).toMatchObject({ outcome: 'queued' });
    const id = await waiting('editor', back);
    const approval = await as('owner', () => approvals.get(id));
    expect(approval.details).toContainEqual({ label: 'Goes back to', value: 'Version 3' });
    const other = { siteId, rollbackToVersionId: randomUUID() };
    await refused(ask('owner', { ...back, input: other }), 'NOT_FOUND');
    for (const input of [
      { siteId },
      { ...PUBLISH.input, ...back.input },
      { ...PUBLISH.input, x: 1 },
    ]) {
      await refused(ask('owner', { type: 'site.publish', input }), 'VALIDATION_ERROR');
    }
  });

  it('runs the handler of the website module once, with IDs only', async () => {
    const got: object[] = [];
    const mail = outbox(database);
    const handlers = [
      defineJob(sitePublishJob, ({ payload }) => {
        got.push(payload);
        return Promise.resolve({ versionNumber: 1 });
      }),
      approvalExpireHandler(() => new Date()),
      emailAlertHandler({ email: mail.sender, webAppUrl: 'http://app.test' }),
    ];
    await mail.deliver(businessId, handlers);
    got.length = 0;
    const id = await waiting('editor', PUBLISH);
    await as('owner', () => approvals.approve(id));
    await mail.deliver(businessId, handlers);
    await mail.deliver(businessId, handlers);
    expect(got).toEqual([
      {
        businessId,
        correlationId: expect.any(String) as string,
        userId: people.editor.userId,
        approvalId: id,
        ...PUBLISH.input,
      },
    ]);
    const log = (await activityOf(database, businessId)).map((entry) => entry.action);
    expect(log).toEqual(
      expect.arrayContaining(['approval.requested', 'approval.approved', 'action.queued']),
    );
  });
});

describe('domain.go_live', () => {
  it.each(['owner', 'admin', 'editor'] as const)('always waits, also for an %s', async (role) => {
    const id = await waiting(role, GO_LIVE);
    const approval = await as('owner', () => approvals.get(id));
    expect(approval.title).toBe('Put sunrise.example.com live');
    await as('owner', () => approvals.approve(id));
    expect(calls.map((call) => call.hook)).toEqual(['requested', 'queued']);
  });

  it('needs a published site and a verified domain, when asked and when approved', async () => {
    await refused(ask('viewer', GO_LIVE), 'FORBIDDEN');
    domain.sitePublished = false;
    await refused(ask('owner', GO_LIVE), 'CONFLICT', 'site_not_published');
    domain.sitePublished = true;
    const id = await waiting('editor', GO_LIVE);
    domain.notReadyReason = 'Add the DNS record first.';
    await refused(ask('owner', GO_LIVE), 'CONFLICT', 'domain_not_ready');
    await refused(
      as('owner', () => approvals.approve(id)),
      'CONFLICT',
      'action_no_longer_allowed',
    );
    expect(calls.map((call) => call.hook)).toEqual(['requested']);
  });

  it('shows the approver the server that other pages come from', async () => {
    domain.originAddress = 'origin.sunrise.example.com';
    const id = await waiting('owner', GO_LIVE);
    expect((await as('admin', () => approvals.get(id))).details).toContainEqual({
      label: 'Other pages come from',
      value: 'origin.sunrise.example.com',
    });
  });
});

it('another business gets 404 for both, and nothing is queued', async () => {
  const other = await createTestBusiness(database, 'site-other');
  for (const request of [PUBLISH, GO_LIVE]) {
    await refused(
      asPerson(database, other.businessId, other.owner, () => gateway.execute(request)),
      'NOT_FOUND',
    );
  }
  expect(calls).toEqual([]);
});

it('without the website module: 503, and nothing is queued', async () => {
  const none = createGateway({ actions: createActionRegistry(websiteActions(undefined)) });
  const before = (await jobsOf('site.publish')).length;
  for (const request of [PUBLISH, GO_LIVE]) {
    await refused(
      as('owner', () => none.execute(request)),
      'SERVICE_UNAVAILABLE',
    );
  }
  expect(await jobsOf('site.publish')).toHaveLength(before);
});
