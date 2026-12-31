/**
 * The jobs that delete a business (D36), on real PostgreSQL and object storage: cutting it off, the grace period, and the
 * erase with files in every bucket. That no table is missed: packages/db business-erasure.integration.test.ts.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { getContext, parseVaultKeys, type EmailMessage } from '@marketing-os/core';
import { createBusinessErasureStore } from '@marketing-os/db/maintenance';
import {
  businessDeletionActions,
  businessDeletionEmailHandler,
  createActionRegistry,
  createGateway,
  type BusinessEraser,
} from '@marketing-os/gateway';
import {
  createS3Storage,
  STORAGE_AREAS,
  storageConfigFromEnv,
  type StorageArea,
  type StorageKey,
} from '@marketing-os/storage';
import { createVault } from '@marketing-os/vault';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../../test/brain-harness.js';
import { businessEraseHandler } from './erase.js';
import { resumeOverdueDeletions } from './overdue.js';
import { businessDeletionStopHandler, STOP_GIVES_UP_MS } from './stop.js';

const harness = createBrainHarness('bizdel');
const { database, as, run, base, createBusiness, logger } = harness;
const config = storageConfigFromEnv(process.env);
if (config === undefined) throw new Error('STORAGE_ENDPOINT is not set (pnpm infra:up).');
const storage = createS3Storage({ config });

const DAY = 86_400_000;
const START = new Date('2026-12-29T10:00:00.000Z');
let now = START;
let emails: EmailMessage[] = [];
let calls: { force: boolean }[] = [];
let answer: () => Promise<'done' | 'wait'> = () => Promise.resolve('done');
beforeEach(() => {
  now = START;
  emails = [];
  calls = [];
  answer = () => Promise.resolve('done');
});
afterAll(async () => {
  await database.close();
});

const erasers: BusinessEraser[] = [
  {
    module: 'test',
    stop: ({ force }) => {
      calls.push({ force });
      return answer();
    },
  },
];
const keys = parseVaultKeys(`v1:${randomBytes(32).toString('base64')}`, 'v1');
if (!keys.ok) throw new Error('bad test keyring');
const vault = createVault({ keyring: keys.keyring, database });
const store = createBusinessErasureStore(database);
const email = {
  send: (message: EmailMessage) => {
    emails.push(message);
    return Promise.resolve();
  },
};
const clock = () => now;
const stopJob = businessDeletionStopHandler({ erasers, vault, now: clock });
const eraseJob = businessEraseHandler({
  erasers,
  store,
  storage,
  email,
  now: clock,
  wait: () => Promise.resolve(),
});
const emailJob = businessDeletionEmailHandler({ email, webAppUrl: 'http://app.test' });
const gateway = createGateway({
  platform: database.platform,
  actions: createActionRegistry(
    businessDeletionActions({ graceDays: () => Promise.resolve(7), now: clock, lockHooks: [] }),
  ),
  now: clock,
});
const act = (business: TestBusiness, type: string) =>
  as(business, () => {
    getContext().markRecentLogin();
    return gateway.execute({ type, input: {} });
  });
const read = (business: TestBusiness) =>
  database.forBusiness(business.businessId).business.findFirst();
const waiting = async (business: TestBusiness, jobName: string) =>
  database
    .forBusiness(business.businessId)
    .outboxEvent.findMany({ where: { jobName }, orderBy: { id: 'asc' } });

/** One file in every area (which bucket each is in, and files in a wrong one: packages/storage's own test). */
const files = (business: TestBusiness) =>
  as(business, () =>
    Promise.all(
      (Object.keys(STORAGE_AREAS) as StorageArea[]).map((area) =>
        storage.write(
          { area, objectId: randomUUID(), name: 'original.txt', contentType: 'text/plain' },
          new TextEncoder().encode('x'),
        ),
      ),
    ),
  );
const filesLeft = async (business: TestBusiness, keys: readonly StorageKey[]) =>
  as(
    business,
    async () => (await Promise.all(keys.map((key) => storage.head(key)))).filter(Boolean).length,
  );

describe('cutting a business off', () => {
  it('destroys every secret once the modules are done, and tells the Owners', async () => {
    const business = await createBusiness('stop');
    await as(
      business,
      () =>
        vault.put({
          kind: 'google',
          provider: 'google',
          externalRef: 'x1',
          value: 'secret-token-1',
        }),
      'system',
    );
    await act(business, 'business.delete');
    expect(await run(stopJob, base(business))).toEqual({ outcome: 'done' });
    expect(calls).toEqual([{ force: false }]);
    const left = await as(business, () => vault.list({ limit: 100 }), 'system');
    expect(left.data.map((secret) => secret.status)).toEqual(['revoked']);
    expect((await read(business))?.deletionStoppedAt).toEqual(START);
    expect(await run(stopJob, base(business))).toEqual({ outcome: 'skipped' });

    await run(emailJob, { ...base(business), about: 'scheduled' });
    expect(emails).toHaveLength(1);
    expect(emails[0]?.subject).toContain('will be deleted on 5 January 2027');
    // Nothing is running on Facebook: no email about it.
    expect(await run(emailJob, { ...base(business), about: 'not_paused' })).toEqual({ sent: 0 });
    expect(await run(emailJob, { ...base(business), about: 'cancelled' })).toEqual({ sent: 0 });
  });

  it('waits for a module that is not finished, tries again after an error, and gives up after a day', async () => {
    const business = await createBusiness('wait');
    await act(business, 'business.delete');
    answer = () => Promise.resolve('wait');
    expect(await run(stopJob, base(business))).toEqual({ outcome: 'wait' });
    const again = (await waiting(business, 'business.deletion_stop')).at(-1);
    expect(again?.runAt).toEqual(new Date(START.getTime() + 2 * 60_000));
    answer = () => Promise.reject(new Error('Facebook is down'));
    await expect(run(stopJob, base(business))).rejects.toThrow('INTERNAL');
    expect((await read(business))?.deletionStoppedAt).toBeNull();
    answer = () => Promise.resolve('wait');
    now = new Date(START.getTime() + STOP_GIVES_UP_MS);
    expect(await run(stopJob, base(business))).toEqual({ outcome: 'done' });
    expect(calls.at(-1)).toEqual({ force: true });
  });

  it('stops when the deletion is cancelled', async () => {
    const business = await createBusiness('cancel');
    await act(business, 'business.delete');
    await act(business, 'business.cancel_deletion');
    expect(await run(stopJob, base(business))).toEqual({ outcome: 'skipped' });
    expect(calls).toEqual([]);
    await run(emailJob, { ...base(business), about: 'cancelled' });
    expect(emails[0]?.subject).toContain('will not be deleted');
    // The old erase job, had it been left behind, does nothing: also after the date.
    now = new Date(START.getTime() + 8 * DAY);
    expect(await run(eraseJob, base(business))).toEqual({ outcome: 'skipped' });
    expect(await read(business)).not.toBeNull();
  });
});

describe('erasing a business', () => {
  it('waits for the date, then removes files in every bucket, rows and the business, and tells the Owners', async () => {
    const business = await createBusiness('erase');
    const other = await createBusiness('neighbour');
    const made = await files(business);
    const kept = await files(other);
    await as(business, () =>
      getContext().db.contactTag.create({
        data: { businessId: business.businessId, name: 'VIP', nameKey: 'vip' },
      }),
    );
    const name = (await read(business))?.name ?? '';
    await act(business, 'business.delete');
    now = new Date(START.getTime() + 7 * DAY - 1);
    expect(await run(eraseJob, base(business))).toEqual({ outcome: 'skipped' });
    expect(await filesLeft(business, made)).toBe(made.length);

    now = new Date(START.getTime() + 7 * DAY);
    // A module that cannot be stopped holds it up only until the last attempt.
    answer = () => Promise.reject(new Error('Facebook is down'));
    await expect(run(eraseJob, base(business))).rejects.toThrow('INTERNAL');
    expect(await read(business)).not.toBeNull();
    expect(emails).toEqual([]);
    expect(await run(eraseJob, base(business), { attemptsMade: 4, maxAttempts: 5 })).toEqual({
      outcome: 'deleted',
      files: made.length,
    });
    expect(await read(business)).toBeNull();
    expect(await filesLeft(business, made)).toBe(0);
    // Looked for by prefix in every bucket, as the job does: there is nothing under this business's folders.
    expect(await as(business, () => storage.deleteBusinessFiles())).toBe(0);
    expect(emails.map((message) => message.subject)).toEqual([`${name} was deleted`]);

    expect(await read(other)).not.toBeNull();
    expect(await filesLeft(other, kept)).toBe(kept.length);
    // Run again: there is no such business.
    await expect(run(eraseJob, base(business))).rejects.toThrow('business_not_found');
    await as(other, () => storage.deleteBusinessFiles());
  });
});

describe('deletions that stand still', () => {
  it('are queued again every hour, once', async () => {
    const stuck = await createBusiness('stuck');
    const due = await createBusiness('due');
    await act(stuck, 'business.delete');
    await act(due, 'business.delete');
    now = new Date(START.getTime() + 2 * 3_600_000);
    await database
      .forBusiness(due.businessId)
      .business.updateMany({ data: { deletionDueAt: START } });
    const ids = new Set([stuck.businessId, due.businessId]);
    // Only this test's businesses: others in the shared test database are not its business.
    const mine = {
      listOverdue: async (limits: Parameters<typeof store.listOverdue>[0]) => {
        const all = await store.listOverdue(limits);
        return {
          stop: all.stop.filter((id) => ids.has(id)),
          erase: all.erase.filter((id) => ids.has(id)),
        };
      },
    };
    expect(await resumeOverdueDeletions({ store: mine, database, logger, now })).toBe(2);
    const hour = now.toISOString().slice(0, 13);
    expect((await waiting(stuck, 'business.deletion_stop')).at(-1)?.jobId).toBe(
      `business.deletion_stop-${stuck.businessId}-${hour}`,
    );
    expect((await waiting(due, 'business.erase')).at(-1)?.jobId).toBe(
      `business.erase-${due.businessId}-${hour}`,
    );
  });
});
