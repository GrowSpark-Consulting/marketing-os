/**
 * The hourly idempotency clean-up (day 11; D15): expired stored responses are deleted in every
 * business and on the user routes; unexpired ones stay. Real PostgreSQL.
 */
import { randomUUID } from 'node:crypto';
import { createMaintenanceStore } from '@marketing-os/db/maintenance';
import { afterAll, describe, expect, it } from 'vitest';
import { createMaintenance } from './maintenance.js';
import { createBrainHarness, type TestBusiness } from './test/brain-harness.js';

const harness = createBrainHarness('maint');
const { database, logger } = harness;
const store = createMaintenanceStore(database);

afterAll(async () => {
  await database.close();
});

async function storedKey(business: TestBusiness, expiresAt: Date) {
  const row = await database.forBusiness(business.businessId).idempotencyKey.create({
    data: {
      businessId: business.businessId,
      userId: business.userId,
      key: `key-${randomUUID()}`,
      fingerprint: 'f'.repeat(64),
      responseStatus: 201,
      responseBody: { name: 'Asha', phone: '+919840011111' },
      lockedUntil: expiresAt,
      expiresAt,
    },
    select: { id: true },
  });
  return row.id;
}

describe('idempotency clean-up (hourly, every business)', () => {
  it('deletes expired stored responses of every business and keeps the rest', async () => {
    const now = new Date();
    const past = new Date(now.getTime() - 60_000);
    const future = new Date(now.getTime() + 60 * 60_000);
    const a = await harness.createBusiness('a');
    const b = await harness.createBusiness('b');
    const expiredA = await storedKey(a, past);
    const expiredB = await storedKey(b, past);
    const liveA = await storedKey(a, future);

    const maintenance = createMaintenance({ store, logger, now: () => now });
    await maintenance.runOnce();

    const left = async (business: TestBusiness) =>
      (
        await database.forBusiness(business.businessId).idempotencyKey.findMany({
          select: { id: true },
        })
      ).map((row) => row.id);
    expect(await left(a)).toEqual([liveA]);
    expect(await left(b)).toEqual([]);
    expect([expiredA, expiredB]).not.toContain(liveA);
  });

  it('never throws: a failing pass is logged and the next one retries', async () => {
    let calls = 0;
    const maintenance = createMaintenance({
      store: {
        deleteExpiredIdempotencyKeys: () => {
          calls += 1;
          return Promise.reject(new Error('database down'));
        },
      },
      logger,
    });
    await expect(maintenance.runOnce()).resolves.toBeUndefined();
    await expect(maintenance.runOnce()).resolves.toBeUndefined();
    expect(calls).toBe(2);
    await maintenance.stop();
  });
});
