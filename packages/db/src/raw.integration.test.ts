/**
 * The raw-SQL helper (queryRawForBusiness) against the real PostgreSQL: it refuses a query that
 * does not bind the business ID and any result row from another business.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from './client.js';
import { Prisma } from './generated/prisma/client.js';
import { queryRawForBusiness } from './raw.js';
import { BUSINESS_A, BUSINESS_B, seedTestBusinesses } from './seed-businesses.js';
import { TenantIsolationError } from './tenant.js';

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === '') {
  throw new Error('DATABASE_URL is not set. Start Docker (pnpm infra:up) and create .env.');
}

const prisma = createPrismaClient({ connectionString: databaseUrl });
const run = `t-${randomUUID().slice(0, 8)}-raw`;

interface SettingRow {
  business_id: string;
  key: string;
}

beforeAll(async () => {
  await seedTestBusinesses(prisma);
  await prisma.businessSetting.createMany({
    data: [
      { businessId: BUSINESS_A.id, key: run, value: 'A' },
      { businessId: BUSINESS_B.id, key: run, value: 'B' },
    ],
  });
});

afterAll(async () => {
  await prisma.businessSetting.deleteMany({ where: { key: run } });
  await prisma.$disconnect();
});

describe('queryRawForBusiness', () => {
  it("returns only the business's rows when the query filters by business_id", async () => {
    const rows = await queryRawForBusiness<SettingRow>(
      prisma,
      BUSINESS_A.id,
      Prisma.sql`SELECT business_id, key FROM business_settings
                 WHERE business_id = ${BUSINESS_A.id}::uuid AND key = ${run}`,
    );
    expect(rows).toEqual([{ business_id: BUSINESS_A.id, key: run }]);
  });

  it('refuses a query that does not bind the business ID', async () => {
    await expect(
      queryRawForBusiness<SettingRow>(
        prisma,
        BUSINESS_A.id,
        Prisma.sql`SELECT business_id, key FROM business_settings WHERE key = ${run}`,
      ),
    ).rejects.toThrow(TenantIsolationError);
  });

  it('refuses results from another business even when the ID is bound', async () => {
    // Binds A's ID but filters wrongly (OR), so B's row comes back: the row check must catch it.
    await expect(
      queryRawForBusiness<SettingRow>(
        prisma,
        BUSINESS_A.id,
        Prisma.sql`SELECT business_id, key FROM business_settings
                   WHERE (business_id = ${BUSINESS_A.id}::uuid OR true) AND key = ${run}`,
      ),
    ).rejects.toThrow(TenantIsolationError);
  });

  it('refuses rows without a business_id column', async () => {
    await expect(
      queryRawForBusiness<SettingRow>(
        prisma,
        BUSINESS_A.id,
        Prisma.sql`SELECT key FROM business_settings
                   WHERE business_id = ${BUSINESS_A.id}::uuid AND key = ${run}`,
      ),
    ).rejects.toThrow(TenantIsolationError);
  });

  it('works inside an interactive transaction', async () => {
    const rows = await prisma.$transaction((tx) =>
      queryRawForBusiness<SettingRow>(
        tx,
        BUSINESS_B.id,
        Prisma.sql`SELECT business_id, key FROM business_settings
                   WHERE business_id = ${BUSINESS_B.id}::uuid AND key = ${run}`,
      ),
    );
    expect(rows.map((r) => r.business_id)).toEqual([BUSINESS_B.id]);
  });

  it('rejects a business ID that is not a UUID', async () => {
    await expect(
      queryRawForBusiness(prisma, 'x', Prisma.sql`SELECT ${'x'} AS business_id`),
    ).rejects.toThrow(TenantIsolationError);
  });
});
