/** The throwaway database of the large tests: migrated, on its own, and gone afterwards. */
import { expect, it } from 'vitest';
import { createPrismaClient } from './client.js';
import { createTemporaryDatabase, isStaleTemporaryDatabase } from './testing.js';

const url = process.env.DATABASE_URL ?? '';

it('has every table and no business, and is gone after drop', { timeout: 60_000 }, async () => {
  const temporary = await createTemporaryDatabase(url, 'selftest');
  const name = new URL(temporary.connectionString).pathname.slice(1);
  const prisma = createPrismaClient({ connectionString: temporary.connectionString });
  try {
    expect(await prisma.business.count()).toBe(0);
    expect(await prisma.platformSetting.count()).toBeGreaterThan(0);
  } finally {
    await prisma.$disconnect();
    await temporary.drop();
  }
  const main = createPrismaClient({ connectionString: url });
  try {
    expect(await main.$queryRaw`SELECT 1 FROM pg_database WHERE datname = ${name}`).toEqual([]);
  } finally {
    await main.$disconnect();
  }
});

it('refuses a server that is not local', async () => {
  await expect(
    createTemporaryDatabase('postgresql://u:p@db.example.com:5432/x', 'selftest'),
  ).rejects.toThrow('local');
});

it('drops only old databases with its own name', () => {
  const now = 1_800_000_000_000;
  const old = String(now - 3 * 60 * 60 * 1000);
  expect(isStaleTemporaryDatabase(`mos_tmp_${old}_perf_0a1b2c3d`, now)).toBe(true);
  expect(isStaleTemporaryDatabase(`mos_tmp_${String(now - 1000)}_perf_0a1b2c3d`, now)).toBe(false);
  for (const name of ['marketing_os', 'postgres', `x_mos_tmp_${old}_perf_0a1b2c3d`, 'mos_tmp_1']) {
    expect(isStaleTemporaryDatabase(name, now)).toBe(false);
  }
});
