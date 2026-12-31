/**
 * The exceptions to "one business at a time" (CLAUDE.md rules 3 and 8). First: docs/cross-business-access.md lists every
 * function that holds the raw client, so a new one fails here until it is described and approved. Then: each one that reads
 * across businesses gives away what the list says and nothing else. The tenant client itself: tenant.integration.test.ts;
 * the vault: secrets.isolation.integration.test.ts; removing a business: business-erasure.integration.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, databaseClientOf, type Database } from './database.js';
import * as maintenance from './maintenance.js';
import { createMetaCallbackStore } from './meta-callbacks.js';
import * as metaForwarder from './meta-forwarder.js';
import { createMetaWebhookStore } from './meta-webhooks.js';
import * as outboxRelay from './outbox-relay.js';
import { createSiteHostStore } from './site-hosts.js';
import { createTaskRecoveryStore } from './task-recovery.js';
import { createTemporaryDatabase, type TemporaryDatabase } from './testing.js';
import { createVaultStore } from './vault-store.js';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string) => readFileSync(join(repo, path), 'utf8');
const now = new Date('2026-12-29T10:00:00.000Z');

let temporary: TemporaryDatabase;
let database: Database;
let mine: string;
let theirs: string;
let gone: string;
let userId: string;

beforeAll(async () => {
  temporary = await createTemporaryDatabase(process.env.DATABASE_URL, 'cross');
  database = createDatabase({ connectionString: temporary.connectionString });
  const user = await database.identity.syncUser({
    provider: 'test',
    providerUserId: 'cross-owner',
    email: 'cross-owner@example.com',
    name: 'Owner',
  });
  userId = user.id;
  const business = async (slug: string) =>
    (await database.identity.createBusinessWithOwner(user.id, { name: slug, slug })).id;
  mine = await business('cross-mine');
  theirs = await business('cross-theirs');
  gone = await business('cross-gone');
}, 180_000);
afterAll(async () => {
  await database.close();
  await temporary.drop();
}, 180_000);

describe('the list in docs/cross-business-access.md', () => {
  const rows = [
    ...read('docs/cross-business-access.md').matchAll(
      /^\| `([\w-]+)`(?: \((\w+)\))?\s*\| `(\w+)`\s*\| (one|none|across)\s*\|/gm,
    ),
  ].map(([, store = '', , fn = '', reach = '']) => ({ name: `${store}.${fn}`, reach }));
  const listed = rows.map(({ name }) => name).sort();

  it('names every function of every store, and nothing that is not there', () => {
    const names = (store: string, value: object) =>
      Object.keys(value).map((key) => `${store}.${key}`);
    expect(listed).toEqual(
      [
        ...names('outbox-relay', outboxRelay.createOutboxRelayStore(database)),
        ...names('maintenance', maintenance.createMaintenanceStore(database)),
        ...names('maintenance', maintenance.createBusinessErasureStore(database)),
        ...names('vault-store', createVaultStore(databaseClientOf(database))),
        ...names('meta-callbacks', createMetaCallbackStore(database)),
        ...names('meta-webhooks', createMetaWebhookStore(database)),
        ...names('meta-forwarder', metaForwarder.createMetaForwarderStore(database)),
        ...names('site-hosts', createSiteHostStore(database)),
        ...names('task-recovery', createTaskRecoveryStore(database)),
        'testing.createTemporaryDatabase',
        // Its own functions are the tenant client and `close`.
        ...Object.entries(database).flatMap(([store, value]: [string, unknown]) =>
          typeof value === 'object' && value !== null ? names(store, value) : [],
        ),
      ].sort(),
    );
  });

  it('every subpath of the package is listed, guarded by ESLint and named in CLAUDE.md', async () => {
    const { exports } = JSON.parse(read('packages/db/package.json')) as {
      exports: Record<string, unknown>;
    };
    const subpaths = Object.keys(exports)
      .filter((path) => path !== '.')
      .map((path) => path.slice(2))
      .sort();
    const inDocs = new Set(rows.map(({ name }) => name.split('.')[0] ?? ''));
    const guard = (await import(
      new URL('../../../eslint/database-guard.js', import.meta.url).href
    )) as {
      ALLOWED_SUBPATH_IMPORTERS: Record<string, string[]>;
    };
    expect(Object.keys(guard.ALLOWED_SUBPATH_IMPORTERS).sort()).toEqual(
      subpaths.map((path) => `@marketing-os/db/${path}`),
    );
    const rules = read('CLAUDE.md');
    for (const path of subpaths) {
      expect(inDocs, path).toContain(path);
      expect(rules, path).toContain(`@marketing-os/db/${path}`);
    }
  });

  it('no other file of the package takes the raw client', () => {
    const src = join(repo, 'packages/db/src');
    const holders = readdirSync(src)
      .filter((file) => file.endsWith('.ts') && !file.includes('.test.'))
      .filter((file) => /databaseClientOf|\bPrismaClient\b/.test(read(`packages/db/src/${file}`)));
    expect(holders.sort()).toEqual([
      'ai-usage.ts',
      'brain-memory.ts',
      'business-erasure.ts',
      'client.ts',
      'consent-audit.ts',
      'database.ts',
      'idempotency.ts',
      'identity.ts',
      // Only the readiness probe: SELECT 1.
      'index.ts',
      'maintenance.ts',
      'meta-callbacks.ts',
      'meta-forwarder.ts',
      'meta-webhooks.ts',
      'metrics-rollup.ts',
      'outbox-relay.ts',
      'platform.ts',
      'raw.ts',
      'seed-businesses.ts',
      'site-hosts.ts',
      'task-recovery.ts',
      'tenant.ts',
      'vault-store.ts',
    ]);
  });
});

const PAGE = '700100';
let connections: Record<'mine' | 'theirs' | 'gone', string>;
let pages: Record<'mine' | 'theirs', string>;

describe('what they give away', () => {
  beforeAll(async () => {
    const connect = async (
      businessId: string,
      status: 'active' | 'disconnected',
      externalUserIds: string[],
    ) =>
      (
        await database.forBusiness(businessId).connectedAccount.create({
          data: { businessId, provider: 'meta', status, externalUserIds },
        })
      ).id;
    connections = {
      mine: await connect(mine, 'active', ['900']),
      theirs: await connect(theirs, 'active', ['900', '901']),
      gone: await connect(gone, 'disconnected', ['900']),
    };
    const page = async (businessId: string, connectedAccountId: string, externalId = PAGE) =>
      (
        await database.forBusiness(businessId).connectedAsset.create({
          data: {
            businessId,
            connectedAccountId,
            kind: 'page',
            externalId,
            name: 'Secret page name',
            checkedAt: now,
          },
        })
      ).id;
    pages = {
      mine: await page(mine, connections.mine),
      theirs: await page(theirs, connections.theirs),
    };
  });

  const statusOf = async (businessId: string, id: string) =>
    (await database.forBusiness(businessId).connectedAsset.findFirstOrThrow({ where: { id } }))
      .leadWebhookStatus;

  it('meta-webhooks: a Page leads to the one business that receives its leads, by ID only', async () => {
    const store = createMetaWebhookStore(database);
    expect(await store.resolveLeadPage(PAGE)).toEqual({ kind: 'unknown' });

    // Somebody else's row under my business: nothing happens to it.
    const claim = { pageId: PAGE, now };
    expect(await store.claimLeadPage({ ...claim, businessId: mine, assetId: pages.theirs })).toBe(
      'missing',
    );
    expect(await statusOf(theirs, pages.theirs)).toBe('not_subscribed');

    expect(await store.claimLeadPage({ ...claim, businessId: mine, assetId: pages.mine })).toBe(
      'claimed',
    );
    expect(await store.claimLeadPage({ ...claim, businessId: theirs, assetId: pages.theirs })).toBe(
      'taken',
    );
    expect(await statusOf(theirs, pages.theirs)).toBe('not_subscribed');
    expect(await store.resolveLeadPage(PAGE)).toEqual({ kind: 'business', businessId: mine });
    for (const odd of ['700101', "' OR 1=1", '']) {
      expect(await store.resolveLeadPage(odd)).toEqual({ kind: 'unknown' });
    }
  });

  it('site-hosts: the business and site of a live address, and nothing about any other', async () => {
    const store = createSiteHostStore(database);
    const siteId = randomUUID();
    const claim = (businessId: string, domain: string, status: 'claimed' | 'live' | 'released') =>
      database.forBusiness(businessId).domainClaim.create({
        data: {
          businessId,
          domain,
          status,
          siteId,
          claimedAt: now,
          liveAt: status === 'live' ? now : null,
          releasedAt: status === 'released' ? now : null,
        },
      });
    await claim(mine, 'mine.example.com', 'live');
    await claim(mine, 'later.example.com', 'claimed');
    await claim(theirs, 'theirs.example.com', 'live');
    await claim(theirs, 'mine.example.com', 'released');

    expect(await store.resolveBusinessByHost('MINE.example.com.:443')).toEqual({
      businessId: mine,
      siteId,
    });
    expect(await store.resolveBusinessByHost('theirs.example.com')).toEqual({
      businessId: theirs,
      siteId,
    });
    for (const host of ['later.example.com', 'example.com', 'a.mine.example.com', "' OR 1=1", '']) {
      expect(await store.resolveBusinessByHost(host), host).toBeNull();
    }
    // The database itself allows one holder per address, also when the code is wrong.
    await expect(claim(theirs, 'later.example.com', 'claimed')).rejects.toThrow();
    // A claim of another business cannot be seen or changed.
    const db = database.forBusiness(theirs);
    expect(await db.domainClaim.count({ where: { domain: 'later.example.com' } })).toBe(0);
    expect(
      (await db.domainClaim.updateMany({ where: { siteId }, data: { siteId: randomUUID() } }))
        .count,
    ).toBe(2);
    expect((await store.resolveBusinessByHost('mine.example.com'))?.businessId).toBe(mine);
  });

  it('task-recovery: the IDs of tasks that wait for a run, page by page, and nothing of what they are', async () => {
    const store = createTaskRecoveryStore(database);
    const task = async (businessId: string, status: 'scheduled' | 'paused' | 'running' | 'done') =>
      (
        await database.forBusiness(businessId).scheduledTask.create({
          data: {
            businessId,
            module: 'brain',
            kind: 'test.task',
            title: 'Secret title',
            payload: { secret: 'payload' },
            status,
            runAt: now,
            nextRunAt: now,
            timezone: 'Asia/Kolkata',
            createdByType: 'system',
            queueJobId: `job-${status}`,
          },
        })
      ).id;
    const own = await task(mine, 'scheduled');
    await task(mine, 'paused');
    await task(mine, 'running');
    await task(theirs, 'done');
    const other = await task(theirs, 'scheduled');
    const suspended = await task(gone, 'scheduled');

    const seen = (businessId: string, taskId: string) => ({
      taskId,
      businessId,
      kind: 'test.task',
      queueJobId: 'job-scheduled',
    });
    await database.forBusiness(gone).business.updateMany({ data: { status: 'suspended' } });
    const first = await store.listScheduledRuns({ afterId: null, limit: 1 });
    expect(first).toEqual([seen(mine, own)]);
    expect(await store.listScheduledRuns({ afterId: own, limit: 10 })).toEqual([
      seen(theirs, other),
    ]);
    expect(await store.listScheduledRuns({ afterId: other, limit: 10 })).toEqual([]);
    // Back again: its tasks are looked at again.
    await database.forBusiness(gone).business.updateMany({ data: { status: 'active' } });
    expect(await store.listScheduledRuns({ afterId: other, limit: 10 })).toEqual([
      seen(gone, suspended),
    ]);
  });

  it('meta-forwarder: only the Page IDs with leads on; a claim learns yes or no', async () => {
    const store = metaForwarder.createMetaForwarderStore(database);
    expect(await store.subscribedPages()).toEqual([PAGE]);
    expect(await store.claimPage(PAGE, 'spoke-a', now)).toBe('taken');
    expect(await store.syncPages([PAGE, '700102'], 'spoke-a', now, now)).toEqual({
      conflicts: [PAGE],
    });
    expect(await store.spokeOfPage(PAGE)).toBeNull();
  });

  it('meta-callbacks: business and connection IDs of that Facebook user only, and never half a request', async () => {
    const store = createMetaCallbackStore(database);
    const seen: object[] = [];
    const request = {
      kind: 'data_deletion' as const,
      externalUserId: '900',
      issuedAt: 1,
      newConfirmationCode: 'CROSSBUSINESS1',
    };
    const job = (businessId: string) => ({
      businessId,
      queue: 'default',
      jobName: 'meta.data_deletion',
      jobId: `cross-${randomUUID()}`,
      payload: {},
      correlationId: 'cross',
    });
    // A job for another business than the connection's: refused, and nothing is stored.
    await expect(store.recordRequest({ ...request, jobFor: () => job(gone) })).rejects.toThrow(
      'must name the business',
    );
    expect(await store.findByCode('CROSSBUSINESS1')).toBeNull();
    expect(await database.forBusiness(gone).outboxEvent.count()).toBe(0);

    const recorded = await store.recordRequest({
      ...request,
      jobFor: (_id, connection) => {
        seen.push(connection);
        return job(connection.businessId);
      },
    });
    expect(recorded.businesses).toBe(2);
    expect(seen).toEqual([
      { businessId: mine, connectionId: connections.mine },
      { businessId: theirs, connectionId: connections.theirs },
    ]);
    // The public status page learns nothing about businesses.
    expect(Object.keys((await store.findByCode('CROSSBUSINESS1')) ?? {}).sort()).toEqual([
      'completedAt',
      'receivedAt',
      'status',
    ]);
  });

  it('outbox-relay: the unsent jobs, with the business of each', async () => {
    const rows = await outboxRelay.createOutboxRelayStore(database).listPending(100);
    const jobs = rows.filter((row) => row.jobName === 'meta.data_deletion');
    expect(jobs.map((row) => row.businessId).sort()).toEqual([mine, theirs].sort());
    expect(Object.keys(jobs[0] ?? {}).sort()).toEqual([
      'attempts',
      'businessId',
      'correlationId',
      'createdAt',
      'id',
      'jobId',
      'jobName',
      'payload',
      'queue',
      'runAt',
    ]);
  });

  it('maintenance: erases a contact only for its own business, and only expired answers', async () => {
    const store = maintenance.createMaintenanceStore(database);
    const { db, id } = {
      db: database.forBusiness(theirs),
      id: (
        await database.forBusiness(theirs).contact.create({
          data: {
            businessId: theirs,
            name: 'Theirs',
            email: 'theirs@example.com',
            source: 'manual',
            createdByType: 'system',
            eraseRequestedAt: now,
          },
        })
      ).id,
    };
    expect(await store.eraseContact(mine, id)).toBeNull();
    expect(await db.contact.count({ where: { id } })).toBe(1);

    const answers = [
      [mine, -1],
      [theirs, -1],
      [theirs, 1],
    ] as const;
    for (const [businessId, hours] of answers) {
      await database.forBusiness(businessId).idempotencyKey.create({
        data: {
          businessId,
          userId,
          key: randomUUID(),
          fingerprint: 'x',
          expiresAt: new Date(now.getTime() + hours * 3_600_000),
          lockedUntil: now,
        },
      });
    }
    expect((await store.deleteExpiredIdempotencyKeys(now)).businessKeys).toBe(2);
    expect(await db.idempotencyKey.count()).toBe(1);
  });

  it('maintenance (erasure): the IDs of deletions that stand still, and no other business can be erased', async () => {
    const store = maintenance.createBusinessErasureStore(database);
    const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
    const limits = { requestedBefore: ago(1), dueBefore: ago(1) };
    expect(await store.listOverdue(limits)).toEqual({ stop: [], erase: [] });
    await database.forBusiness(gone).business.updateMany({
      data: {
        deletionRequestedAt: ago(9),
        deletionDueAt: ago(2),
        deletionRequestedByUserId: userId,
      },
    });
    const overdue = await store.listOverdue(limits);
    expect(new Set([...overdue.stop, ...overdue.erase])).toEqual(new Set([gone]));
    expect(await store.claim(mine, now)).toBe(false);
    expect(await store.finish(mine, now)).toBe(false);
    expect(await database.forBusiness(mine).business.count()).toBe(1);
  });

  it('identity: only the businesses of the user, and an invitation gives its business ID only', async () => {
    const stranger = await database.identity.syncUser({
      provider: 'test',
      providerUserId: 'cross-stranger',
      email: 'cross-stranger@example.com',
      name: 'Stranger',
    });
    expect(await database.identity.listBusinessesForUser(stranger.id)).toEqual([]);
    expect(await database.identity.findInvitationBusinessId(randomUUID())).toBeNull();
  });

  it('counts never include another business', async () => {
    expect((await database.consentAudit.people(mine)).contacts).toBe(0);
    expect(await database.consentAudit.records(mine, 'UTC')).toEqual([]);
    const long = [new Date(0), new Date(now.getTime() + 86_400_000)] as const;
    expect(await database.aiUsage.creditsByDay(mine, ...long, 'UTC')).toEqual([]);
    expect(await database.brainMemory.listHashes(mine)).toEqual([]);
  });
});
