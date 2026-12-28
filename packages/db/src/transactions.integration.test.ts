/**
 * runSerializable against the real PostgreSQL: a write-skew race between two serializable
 * transactions is detected (one fails with a conflict) and retried, so the invariant holds.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from './client.js';
import { isTransactionConflict } from './errors.js';
import { BUSINESS_A, seedTestBusinesses } from './seed-businesses.js';
import { forBusiness } from './tenant.js';
import { runSerializable, SERIALIZABLE_ATTEMPTS } from './transactions.js';

const url = process.env.DATABASE_URL ?? '';
const prisma = createPrismaClient({ connectionString: url });
const db = forBusiness(prisma, BUSINESS_A.id);
const prefix = `tx-${Date.now()}-`;

beforeAll(async () => {
  if (url === '') throw new Error('DATABASE_URL is not set.');
  await seedTestBusinesses(prisma);
});

afterAll(async () => {
  await prisma.featureFlag.deleteMany({ where: { key: { startsWith: prefix } } });
  await prisma.$disconnect();
});

/** Invariant: at most one enabled flag with the prefix. Each transaction enables "its" flag if none is. */
async function enableIfNoneEnabled(name: string, attempts: number) {
  return runSerializable(
    db,
    async (tx) => {
      const enabled = await tx.featureFlag.count({
        where: { key: { startsWith: prefix }, enabled: true },
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (enabled > 0) return false;
      await tx.featureFlag.update({
        where: { businessId_key: { businessId: BUSINESS_A.id, key: `${prefix}${name}` } },
        data: { enabled: true },
      });
      return true;
    },
    attempts,
  );
}

describe('runSerializable', () => {
  beforeAll(async () => {
    for (const name of ['a', 'b']) {
      await prisma.featureFlag.create({
        data: { businessId: BUSINESS_A.id, key: `${prefix}${name}`, enabled: false },
      });
    }
  });

  it('without retries, one of two racing transactions fails with a conflict', async () => {
    const results = await Promise.allSettled([
      enableIfNoneEnabled('a', 1),
      enableIfNoneEnabled('b', 1),
    ]);
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(isTransactionConflict((rejected[0] as PromiseRejectedResult).reason)).toBe(true);
    await prisma.featureFlag.updateMany({
      where: { key: { startsWith: prefix } },
      data: { enabled: false },
    });
  });

  it('with retries, both finish and the invariant holds', async () => {
    // As many attempts as the product makes: with only 3, two transactions of 50 ms sometimes met again
    // each time on a busy machine.
    const results = await Promise.all([
      enableIfNoneEnabled('a', SERIALIZABLE_ATTEMPTS),
      enableIfNoneEnabled('b', SERIALIZABLE_ATTEMPTS),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(
      await prisma.featureFlag.count({ where: { key: { startsWith: prefix }, enabled: true } }),
    ).toBe(1);
  });
});
