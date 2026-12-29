/**
 * The website's two actions (V1 plan 9.7; D33) against the real PostgreSQL, with a stand-in for the website
 * module: who may, what waits in the inbox for each role and for the AI, what is checked again on approve, and that
 * the module's own handler gets the job.
 */
import { randomUUID } from 'node:crypto';
import { goLiveSummarySchema } from '@marketing-os/contracts';
import { AppError, ConflictError, getContext } from '@marketing-os/core';
import { defineJob } from '@marketing-os/queue';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createActionRegistry } from './actions.js';
import { createApprovals } from './approvals.js';
import { createGateway, type ExecuteRequest } from './gateway.js';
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
const runId = siteId.slice(0, 8);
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
const gateway = createGateway({ platform: database.platform, actions });
const approvals = createApprovals({ database, platform: database.platform, actions });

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
  const pages = [
    { path: '/offers', title: 'Offers' },
    { path: '/', title: 'Home' },
  ];
  site = {
    siteName: 'Sunrise Dental',
    pages: [...pages],
    domains: [],
    publishedBefore: true,
    draftVersion: 7,
  };
  domain = {
    siteId,
    domain: `sunrise-${runId}.example.com`,
    siteName: 'Sunrise Dental',
    modeLabel: 'We host the whole website',
    originAddress: null,
    publishedVersion: 4,
    pages: [...pages],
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
const ask = (role: Role, request: ExecuteRequest) => as(role, () => gateway.execute(request));
const system = <T>(work: () => Promise<T>) => asSystemTest(database, businessId, work);
const jobsOf = (jobName: string) =>
  system(() => getContext().db.outboxEvent.findMany({ where: { jobName } }));
async function waiting(role: Role, request: ExecuteRequest): Promise<string> {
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

/** What the first request answers instead of doing anything. */
async function summaryFor(role: Role, request: { type: string; input: unknown; reason?: string }) {
  const error: unknown = await ask(role, request).then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof ConflictError)) throw new Error('expected a 409');
  const details = z
    .strictObject({ reason: z.literal('confirmation_required'), summary: goLiveSummarySchema })
    .parse(error.details);
  return details.summary;
}
const confirmed = async (role: Role, request: { type: string; input: unknown }) => {
  const { version } = await summaryFor(role, request);
  return ask(role, { ...request, confirm: true, summaryVersion: version });
};

describe('an Owner or Admin confirms what goes live, then it runs at once', () => {
  it.each(['owner', 'admin'] as const)('%s: first publish', async (role) => {
    site.publishedBefore = false;
    const before = (await jobsOf('site.publish')).length;
    const logged = (await activityOf(database, businessId)).length;
    const summary = await summaryFor(role, PUBLISH);
    expect(summary).toEqual({
      version: expect.stringMatching(/^[0-9a-f]{32}$/) as string,
      action: 'site.publish',
      siteName: 'Sunrise Dental',
      pages: [
        { path: '/', title: 'Home' },
        { path: '/offers', title: 'Offers' },
      ],
      pageCount: 2,
      snapshot: { kind: 'draft', version: 7 },
      firstPublish: true,
      domains: [],
    });
    // A question: nothing queued, asked for or logged.
    expect(await jobsOf('site.publish')).toHaveLength(before);
    expect(await activityOf(database, businessId)).toHaveLength(logged);
    expect(calls).toEqual([]);

    const done = await ask(role, { ...PUBLISH, confirm: true, summaryVersion: summary.version });
    expect(done).toMatchObject({ outcome: 'queued', selfApproved: true });
    expect(await jobsOf('site.publish')).toHaveLength(before + 1);
    expect(calls.map((call) => call.hook)).toEqual(['queued']);
    const entries = (await activityOf(database, businessId)).filter(
      (entry) => entry.action === 'action.queued',
    );
    expect(entries.map((entry) => entry.metadata)).toContainEqual(
      expect.objectContaining({ confirmed: true, summaryVersion: summary.version }),
    );
  });

  it.each(['owner', 'admin'] as const)('%s: a later publish and a domain too', async (role) => {
    expect(await confirmed(role, PUBLISH)).toMatchObject({ outcome: 'queued' });
    domain.originAddress = 'origin.sunrise.example.com';
    const summary = await summaryFor(role, GO_LIVE);
    expect(summary).toMatchObject({
      action: 'domain.go_live',
      pageCount: 2,
      snapshot: { kind: 'published_version', version: 4 },
      domains: [
        {
          domain: domain.domain,
          modeLabel: 'We host the whole website',
          originAddress: 'origin.sunrise.example.com',
        },
      ],
    });
    expect(await confirmed(role, GO_LIVE)).toMatchObject({ outcome: 'queued', selfApproved: true });
  });

  it('both fields are needed, and only the summary of this very request counts', async () => {
    const { version } = await summaryFor('owner', PUBLISH);
    const forDomain = (await summaryFor('owner', GO_LIVE)).version;
    for (const more of [
      { confirm: true },
      { summaryVersion: version },
      { confirm: false, summaryVersion: version },
      { confirm: true, summaryVersion: forDomain },
    ]) {
      await refused(ask('owner', { ...PUBLISH, ...more }), 'CONFLICT', 'confirmation_required');
    }
    expect(calls).toEqual([]);
  });

  it('something changed after the summary: asked again, with what is true now', async () => {
    const { version } = await summaryFor('owner', GO_LIVE);
    domain.modeLabel = 'Only /offers';
    const again = ask('owner', { ...GO_LIVE, confirm: true, summaryVersion: version });
    await refused(again, 'CONFLICT', 'confirmation_required');
    const now = await summaryFor('owner', GO_LIVE);
    expect(now.version).not.toBe(version);
    expect(now.domains[0]?.modeLabel).toBe('Only /offers');
    // The order in which the module lists its pages is not a change.
    site.pages.reverse();
    const before = await summaryFor('owner', PUBLISH);
    site.pages.reverse();
    expect((await summaryFor('owner', PUBLISH)).version).toBe(before.version);
  });

  it('a long list of pages is cut, never the count', async () => {
    site.pages = Array.from({ length: 501 }, (_, i) => ({ path: `/p${String(i)}`, title: 'P' }));
    const summary = await summaryFor('owner', PUBLISH);
    expect([summary.pages.length, summary.pageCount]).toEqual([500, 501]);
  });
});

describe('site.publish', () => {
  it('an Editor waits in the inbox, confirmed or not; an Admin approves without a second summary', async () => {
    site.publishedBefore = false;
    const before = (await jobsOf('site.publish')).length;
    await waiting('editor', { ...PUBLISH, confirm: true, summaryVersion: 'x' });
    calls = [];
    const id = await waiting('editor', PUBLISH);
    expect(calls).toEqual([{ hook: 'requested', action: PUBLISH, id }]);
    expect(await jobsOf('site.publish')).toHaveLength(before);
    const approval = await as('owner', () => approvals.get(id));
    expect(approval).toMatchObject({ actionType: 'site.publish', status: 'pending' });
    expect(approval.details).toEqual(
      expect.arrayContaining([
        { label: 'First publish', value: 'Yes' },
        { label: 'Pages', value: '2' },
      ]),
    );
    await refused(
      as('editor', () => approvals.approve(id)),
      'FORBIDDEN',
    );
    const done = await as('admin', () => approvals.approve(id));
    expect(done).toMatchObject({ status: 'approved', jobId: `action-${id}` });
    expect(await jobsOf('site.publish')).toHaveLength(before + 1);
    expect(calls.at(-1)).toMatchObject({ hook: 'queued', id: `action-${id}` });
  });

  it('a Viewer may not, and is shown no summary', async () => {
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
    for (const request of [PUBLISH, GO_LIVE]) {
      const { version } = await summaryFor('owner', request);
      const ai = (more: { reason?: string; confirm?: boolean; summaryVersion?: string }) =>
        asAi(database, businessId, people.owner, () => gateway.execute({ ...request, ...more }));
      await refused(ai({}), 'VALIDATION_ERROR', 'ai_reason_required');
      // Also when it claims that somebody confirmed.
      const claimed = { reason: 'New hours.', confirm: true, summaryVersion: version };
      expect(await ai(claimed)).toMatchObject({ outcome: 'pending_approval' });
    }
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
    expect((await summaryFor('admin', back)).snapshot).toEqual({
      kind: 'published_version',
      version: 3,
    });
    expect(await confirmed('admin', back)).toMatchObject({ outcome: 'queued' });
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
  it('waits for an Editor', async () => {
    const id = await waiting('editor', GO_LIVE);
    const approval = await as('owner', () => approvals.get(id));
    expect(approval.title).toBe(`Put ${domain.domain} live`);
    await as('owner', () => approvals.approve(id));
    expect(calls.map((call) => call.hook)).toEqual(['requested', 'queued']);
  });

  it('needs a published site and a verified domain, when asked and when approved', async () => {
    await refused(ask('viewer', GO_LIVE), 'FORBIDDEN');
    domain.publishedVersion = null;
    await refused(ask('owner', GO_LIVE), 'CONFLICT', 'site_not_published');
    domain.publishedVersion = 4;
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
    const id = await waiting('editor', GO_LIVE);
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
  const none = createGateway({
    platform: database.platform,
    actions: createActionRegistry(websiteActions(undefined)),
  });
  const before = (await jobsOf('site.publish')).length;
  for (const request of [PUBLISH, GO_LIVE]) {
    await refused(
      as('owner', () => none.execute(request)),
      'SERVICE_UNAVAILABLE',
    );
  }
  expect(await jobsOf('site.publish')).toHaveLength(before);
});
