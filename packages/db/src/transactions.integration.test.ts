/**
 * runSerializable against the real PostgreSQL: a write-skew race between two serializable
 * transactions is detected (one fails with a conflict) and retried, so the invariant holds.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from './client.js';
import { classifyDatabaseError, isTransactionConflict } from './errors.js';
import { BUSINESS_A, seedTestBusinesses } from './seed-businesses.js';
import { forBusiness, TenantIsolationError, type TenantClient } from './tenant.js';
import { readWithoutJit, runSerializable, SERIALIZABLE_ATTEMPTS } from './transactions.js';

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

describe('readWithoutJit', () => {
  it('switches JIT off for its own transaction only, on the same connection', async () => {
    const one = createPrismaClient({ connectionString: url, poolMax: 1 });
    const jit = async (client: Pick<typeof one, '$queryRaw'>) => {
      const [row] = await client.$queryRaw<{ jit: string }[]>`SELECT current_setting('jit') AS jit`;
      return row?.jit;
    };
    try {
      // Whatever the server's default is, this connection starts with it on.
      await one.$executeRaw`SET jit = on`;
      // The raw client in place of a tenant client, which could not ask for the setting.
      const inside = await readWithoutJit(one as unknown as TenantClient, (tx) =>
        jit(tx as unknown as typeof one),
      );
      expect(inside).toBe('off');
      expect(await jit(one)).toBe('on');
      const failed = readWithoutJit(one as unknown as TenantClient, () =>
        Promise.reject(new Error('x')),
      );
      await expect(failed).rejects.toThrow('x');
      expect(await jit(one)).toBe('on');
    } finally {
      await one.$disconnect();
    }
  });

  it('works on the tenant client, which still sees one business and refuses other raw SQL', async () => {
    const rows = await readWithoutJit(db, (tx) => tx.featureFlag.findMany());
    expect(rows.every((row) => row.businessId === BUSINESS_A.id)).toBe(true);
    for (const statement of ['SET LOCAL jit = on', 'SET jit = off', 'SELECT 1']) {
      await expect(
        readWithoutJit(db, (tx) =>
          (tx as unknown as typeof prisma).$executeRaw(
            Object.assign([statement], { raw: [statement] }),
          ),
        ),
      ).rejects.toThrow(TenantIsolationError);
    }
  });
});

describe('the limits of a transaction (Week 5: a stalled disk failed the import test)', () => {
  it('outlives a stall of more than 5 seconds; out of time is an outage, to try again', async () => {
    const [survived, error] = await Promise.all([
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_sleep(6)::text`;
        return tx.featureFlag.count({ where: { key: 'none' } });
      }),
      prisma
        .$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT pg_sleep(0.3)::text`;
            await tx.featureFlag.count();
          },
          { timeout: 100 },
        )
        .then(
          () => undefined,
          (thrown: unknown) => thrown,
        ),
    ]);
    expect(survived).toBe(0);
    expect(error).toMatchObject({ code: 'P2028' });
    expect(classifyDatabaseError(error)).toBe('unavailable');
  }, 20_000);
});
