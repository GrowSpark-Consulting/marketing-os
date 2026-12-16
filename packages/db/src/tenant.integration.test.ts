/**
 * Tenant isolation against the real PostgreSQL (Week 1 plan day 2). Acting as Business A must
 * never read or change Business B's rows, for every operation, inside transactions and through
 * nested writes. Fails (does not skip) when the database is unreachable.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrismaClient, type PrismaClient } from './client.js';
import { BUSINESS_A, BUSINESS_B, seedTestBusinesses } from './seed-businesses.js';
import { forBusiness, TenantIsolationError, type TenantClient } from './tenant.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set. Start Docker (pnpm infra:up) and create .env from .env.example.`,
    );
  }
  return value;
}

const prisma: PrismaClient = createPrismaClient({ connectionString: requireEnv('DATABASE_URL') });
const asA: TenantClient = forBusiness(prisma, BUSINESS_A.id);

/** Unique per test run, so parallel runs and leftovers never collide. */
const run = randomUUID().slice(0, 8);
const key = (name: string) => `t-${run}-${name}`;

/** Rows of Business B, created with the raw client before each test. */
let bSetting: { id: string; key: string };
let aSetting: { id: string; key: string };

async function snapshotB() {
  return prisma.businessSetting.findMany({
    where: { businessId: BUSINESS_B.id, key: { startsWith: `t-${run}-` } },
    orderBy: { key: 'asc' },
  });
}

beforeAll(async () => {
  await seedTestBusinesses(prisma);
});

beforeEach(async () => {
  await prisma.businessSetting.deleteMany({ where: { key: { startsWith: `t-${run}-` } } });
  await prisma.featureFlag.deleteMany({ where: { key: { startsWith: `t-${run}-` } } });
  aSetting = await prisma.businessSetting.create({
    data: { businessId: BUSINESS_A.id, key: key('shared'), value: { owner: 'A' } },
  });
  bSetting = await prisma.businessSetting.create({
    data: { businessId: BUSINESS_B.id, key: key('shared'), value: { owner: 'B' } },
  });
  await prisma.businessSetting.create({
    data: { businessId: BUSINESS_B.id, key: key('b-only'), value: { owner: 'B' } },
  });
});

afterAll(async () => {
  await prisma.businessSetting.deleteMany({ where: { key: { startsWith: `t-${run}-` } } });
  await prisma.featureFlag.deleteMany({ where: { key: { startsWith: `t-${run}-` } } });
  await prisma.$disconnect();
});

const mine = { key: { startsWith: `t-${run}-` } };

/**
 * Prisma's types require businessId on create, so typed code passes it (from the context). Untyped
 * callers (plain JS, JSON spread into data) may still omit it: the runtime must then set it.
 */
function untypedWithoutBusinessId<T extends object>(data: T): T & { businessId: string } {
  return data as T & { businessId: string };
}

describe('forBusiness: setup', () => {
  it('rejects a business ID that is not a UUID', () => {
    expect(() => forBusiness(prisma, 'not-a-uuid')).toThrow(TenantIsolationError);
    expect(() => forBusiness(prisma, '')).toThrow(TenantIsolationError);
  });

  it('accepts an upper-case UUID and still scopes to the business', async () => {
    const upper = forBusiness(prisma, BUSINESS_A.id.toUpperCase());
    const rows = await upper.businessSetting.findMany({ where: mine });
    expect(rows.map((r) => r.businessId)).toEqual([BUSINESS_A.id]);
  });
});

describe('reads never return Business B rows', () => {
  it('findMany', async () => {
    const rows = await asA.businessSetting.findMany({ where: mine });
    expect(rows).toHaveLength(1);
    expect(rows.every((r) => r.businessId === BUSINESS_A.id)).toBe(true);
  });

  it('findMany with no arguments', async () => {
    const rows = await asA.businessSetting.findMany();
    expect(rows.some((r) => r.businessId !== BUSINESS_A.id)).toBe(false);
  });

  it('findFirst and findFirstOrThrow for a key only B has', async () => {
    expect(await asA.businessSetting.findFirst({ where: { key: key('b-only') } })).toBeNull();
    await expect(
      asA.businessSetting.findFirstOrThrow({ where: { key: key('b-only') } }),
    ).rejects.toMatchObject({ code: 'P2025' });
  });

  it("findUnique and findUniqueOrThrow by B's row ID", async () => {
    expect(await asA.businessSetting.findUnique({ where: { id: bSetting.id } })).toBeNull();
    await expect(
      asA.businessSetting.findUniqueOrThrow({ where: { id: bSetting.id } }),
    ).rejects.toMatchObject({ code: 'P2025' });
    expect(await asA.businessSetting.findUnique({ where: { id: aSetting.id } })).not.toBeNull();
  });

  it('findUnique by the compound key with the current business works', async () => {
    const row = await asA.businessSetting.findUnique({
      where: { businessId_key: { businessId: BUSINESS_A.id, key: key('shared') } },
    });
    expect(row?.id).toBe(aSetting.id);
  });

  it('count, aggregate and groupBy', async () => {
    expect(await asA.businessSetting.count({ where: mine })).toBe(1);
    const agg = await asA.businessSetting.aggregate({ where: mine, _count: { _all: true } });
    expect(agg._count._all).toBe(1);
    const groups = await asA.businessSetting.groupBy({
      by: ['businessId'],
      where: mine,
      _count: { _all: true },
    });
    expect(groups).toEqual([{ businessId: BUSINESS_A.id, _count: { _all: 1 } }]);
  });

  it('a filter on another relation cannot reach B (relation filter is checked)', async () => {
    await expect(
      asA.businessSetting.findMany({ where: { business: { id: BUSINESS_B.id } } }),
    ).rejects.toThrow(TenantIsolationError);
    await expect(
      asA.businessSetting.findMany({ where: { business: { is: { slug: BUSINESS_B.slug } } } }),
    ).resolves.toEqual([]);
  });

  it('Business: only the current business is visible', async () => {
    const businesses = await asA.business.findMany();
    expect(businesses.map((b) => b.id)).toEqual([BUSINESS_A.id]);
    expect(await asA.business.findFirst({ where: { slug: BUSINESS_B.slug } })).toBeNull();
    expect(await asA.business.count()).toBe(1);
    expect((await asA.business.findUnique({ where: { slug: BUSINESS_A.slug } }))?.id).toBe(
      BUSINESS_A.id,
    );
  });

  it('Business: include of related rows stays in the business', async () => {
    const business = await asA.business.findUnique({
      where: { id: BUSINESS_A.id },
      include: { settings: { where: mine } },
    });
    expect(business?.settings.map((s) => s.businessId)).toEqual([BUSINESS_A.id]);
  });
});

describe('code that passes a different business ID throws', () => {
  const foreignFilters: [string, () => Promise<unknown>][] = [
    [
      'where.businessId',
      () => asA.businessSetting.findMany({ where: { businessId: BUSINESS_B.id } }),
    ],
    [
      'where.businessId.in',
      () =>
        asA.businessSetting.findMany({
          where: { businessId: { in: [BUSINESS_A.id, BUSINESS_B.id] } },
        }),
    ],
    [
      'where.OR[].businessId',
      () =>
        asA.businessSetting.findMany({
          where: { OR: [{ key: 'x' }, { businessId: BUSINESS_B.id }] },
        }),
    ],
    [
      'where.NOT.businessId',
      () =>
        asA.businessSetting.findMany({ where: { NOT: { businessId: { equals: BUSINESS_B.id } } } }),
    ],
    [
      'compound unique key',
      () =>
        asA.businessSetting.findUnique({
          where: { businessId_key: { businessId: BUSINESS_B.id, key: key('shared') } },
        }),
    ],
    ['count', () => asA.businessSetting.count({ where: { businessId: BUSINESS_B.id } })],
    [
      'updateMany',
      () =>
        asA.businessSetting.updateMany({
          where: { businessId: BUSINESS_B.id },
          data: { value: 1 },
        }),
    ],
    ['deleteMany', () => asA.businessSetting.deleteMany({ where: { businessId: BUSINESS_B.id } })],
    ['Business.findUnique', () => asA.business.findUnique({ where: { id: BUSINESS_B.id } })],
    [
      'include where',
      () =>
        asA.business.findMany({
          include: { settings: { where: { businessId: BUSINESS_B.id } } },
        }),
    ],
    [
      '_count select where',
      () =>
        asA.business.findMany({
          select: { _count: { select: { settings: { where: { businessId: BUSINESS_B.id } } } } },
        }),
    ],
  ];

  it.each(foreignFilters)('%s', async (_name, call) => {
    await expect(call()).rejects.toThrow(TenantIsolationError);
    expect(await snapshotB()).toHaveLength(2);
  });
});

describe('writes are scoped to the current business', () => {
  it('create without businessId (an untyped caller) still gets the current business', async () => {
    const row = await asA.businessSetting.create({
      data: untypedWithoutBusinessId({ key: key('new'), value: 1 }),
    });
    expect(row.businessId).toBe(BUSINESS_A.id);
  });

  it('create with the current businessId is allowed', async () => {
    const row = await asA.businessSetting.create({
      data: { businessId: BUSINESS_A.id, key: key('explicit'), value: 1 },
    });
    expect(row.businessId).toBe(BUSINESS_A.id);
  });

  it('create with the wrong businessId throws and writes nothing', async () => {
    await expect(
      asA.businessSetting.create({
        data: { businessId: BUSINESS_B.id, key: key('evil'), value: 1 },
      }),
    ).rejects.toThrow(TenantIsolationError);
    expect(await snapshotB()).toHaveLength(2);
  });

  it('createMany and createManyAndReturn set businessId; a wrong one throws', async () => {
    const result = await asA.featureFlag.createMany({
      data: [
        untypedWithoutBusinessId({ key: key('f1') }),
        { businessId: BUSINESS_A.id, key: key('f2'), enabled: true },
      ],
    });
    expect(result.count).toBe(2);
    const returned = await asA.featureFlag.createManyAndReturn({
      data: [{ businessId: BUSINESS_A.id, key: key('f3') }],
    });
    expect(returned.map((f) => f.businessId)).toEqual([BUSINESS_A.id]);
    expect(await prisma.featureFlag.count({ where: { businessId: BUSINESS_A.id, ...mine } })).toBe(
      3,
    );

    await expect(
      asA.featureFlag.createMany({
        data: [
          { businessId: BUSINESS_A.id, key: key('f4') },
          { businessId: BUSINESS_B.id, key: key('f5') },
        ],
      }),
    ).rejects.toThrow(TenantIsolationError);
    expect(await prisma.featureFlag.count({ where: { businessId: BUSINESS_B.id, ...mine } })).toBe(
      0,
    );
  });

  it("update of B's row by ID finds nothing and leaves it unchanged", async () => {
    await expect(
      asA.businessSetting.update({ where: { id: bSetting.id }, data: { value: 'hacked' } }),
    ).rejects.toMatchObject({ code: 'P2025' });
    expect((await snapshotB()).map((r) => r.value)).toEqual([{ owner: 'B' }, { owner: 'B' }]);
  });

  it('updateMany and updateManyAndReturn change only A rows', async () => {
    const result = await asA.businessSetting.updateMany({
      where: mine,
      data: { value: 'changed' },
    });
    expect(result.count).toBe(1);
    const returned = await asA.businessSetting.updateManyAndReturn({
      where: mine,
      data: { value: 'again' },
    });
    expect(returned.map((r) => r.businessId)).toEqual([BUSINESS_A.id]);
    expect((await snapshotB()).map((r) => r.value)).toEqual([{ owner: 'B' }, { owner: 'B' }]);
  });

  it('update cannot move a row to another business', async () => {
    await expect(
      asA.businessSetting.update({
        where: { id: aSetting.id },
        data: { businessId: BUSINESS_B.id },
      }),
    ).rejects.toThrow(TenantIsolationError);
    await expect(
      asA.businessSetting.updateMany({ where: mine, data: { businessId: BUSINESS_B.id } }),
    ).rejects.toThrow(TenantIsolationError);
    expect(await snapshotB()).toHaveLength(2);
  });

  it("delete of B's row finds nothing; deleteMany removes only A rows", async () => {
    await expect(asA.businessSetting.delete({ where: { id: bSetting.id } })).rejects.toMatchObject({
      code: 'P2025',
    });
    expect((await asA.businessSetting.deleteMany({ where: mine })).count).toBe(1);
    expect(await snapshotB()).toHaveLength(2);
  });

  it("upsert on B's row ID creates in A and leaves B unchanged", async () => {
    const row = await asA.businessSetting.upsert({
      where: { id: bSetting.id },
      create: { businessId: BUSINESS_A.id, key: key('upserted'), value: 'new' },
      update: { value: 'hacked' },
    });
    expect(row.businessId).toBe(BUSINESS_A.id);
    expect(row.id).not.toBe(bSetting.id);
    expect((await snapshotB()).map((r) => r.value)).toEqual([{ owner: 'B' }, { owner: 'B' }]);
  });

  it('upsert by compound key updates the A row', async () => {
    const row = await asA.businessSetting.upsert({
      where: { businessId_key: { businessId: BUSINESS_A.id, key: key('shared') } },
      create: { businessId: BUSINESS_A.id, key: key('shared'), value: 'created' },
      update: { value: 'updated' },
    });
    expect(row.id).toBe(aSetting.id);
    expect(row.value).toBe('updated');
  });

  it('upsert with a wrong businessId in create throws', async () => {
    await expect(
      asA.businessSetting.upsert({
        where: { id: randomUUID() },
        create: { businessId: BUSINESS_B.id, key: key('evil'), value: 1 },
        update: {},
      }),
    ).rejects.toThrow(TenantIsolationError);
  });

  it('Business: update is limited to the current business; create, upsert and delete are refused', async () => {
    const updated = await asA.business.update({
      where: { id: BUSINESS_A.id },
      data: { name: BUSINESS_A.name },
    });
    expect(updated.id).toBe(BUSINESS_A.id);
    expect((await asA.business.updateMany({ data: { name: BUSINESS_A.name } })).count).toBe(1);
    await expect(
      asA.business.update({ where: { id: BUSINESS_B.id }, data: { name: 'hacked' } }),
    ).rejects.toThrow(TenantIsolationError);
    await expect(
      asA.business.update({ where: { slug: BUSINESS_B.slug }, data: { name: 'hacked' } }),
    ).rejects.toMatchObject({ code: 'P2025' });
    await expect(
      asA.business.update({ where: { id: BUSINESS_A.id }, data: { id: BUSINESS_B.id } }),
    ).rejects.toThrow(TenantIsolationError);
    await expect(asA.business.create({ data: { name: 'x', slug: key('biz') } })).rejects.toThrow(
      TenantIsolationError,
    );
    await expect(
      asA.business.upsert({
        where: { id: BUSINESS_A.id },
        create: { name: 'x', slug: key('biz') },
        update: {},
      }),
    ).rejects.toThrow(TenantIsolationError);
    await expect(asA.business.delete({ where: { id: BUSINESS_A.id } })).rejects.toThrow(
      TenantIsolationError,
    );
    await expect(asA.business.deleteMany()).rejects.toThrow(TenantIsolationError);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: BUSINESS_B.id } })).name).toBe(
      BUSINESS_B.name,
    );
  });
});

describe('nested writes cannot reach another business', () => {
  it('connect to another business through the business relation throws', async () => {
    await expect(
      asA.businessSetting.create({
        data: { key: key('evil'), value: 1, business: { connect: { id: BUSINESS_B.id } } },
      }),
    ).rejects.toThrow(TenantIsolationError);
    await expect(
      asA.businessSetting.update({
        where: { id: aSetting.id },
        data: { business: { connect: { id: BUSINESS_B.id } } },
      }),
    ).rejects.toThrow(TenantIsolationError);
    expect(await snapshotB()).toHaveLength(2);
  });

  it('creating a Business through a nested write throws', async () => {
    await expect(
      asA.businessSetting.update({
        where: { id: aSetting.id },
        data: { business: { create: { name: 'x', slug: key('nested-biz') } } },
      }),
    ).rejects.toThrow(TenantIsolationError);
  });

  it.each(['connect', 'set', 'connectOrCreate'] as const)(
    "Business.settings.%s with B's row throws and B keeps it",
    async (op) => {
      const ops = {
        connect: { connect: { id: bSetting.id } },
        set: { set: [{ id: bSetting.id }] },
        connectOrCreate: {
          connectOrCreate: {
            where: { id: bSetting.id },
            create: { key: key('coc'), value: 1 },
          },
        },
      }[op];
      await expect(
        asA.business.update({ where: { id: BUSINESS_A.id }, data: { settings: ops } }),
      ).rejects.toThrow(TenantIsolationError);
      const b = await prisma.businessSetting.findUniqueOrThrow({ where: { id: bSetting.id } });
      expect(b.businessId).toBe(BUSINESS_B.id);
    },
  );

  it('nested create and createMany under Business land in the current business', async () => {
    await asA.business.update({
      where: { id: BUSINESS_A.id },
      data: {
        settings: { create: { key: key('nested'), value: 1 } },
        featureFlags: { createMany: { data: [{ key: key('nested-flag') }] } },
      },
    });
    expect(
      (await prisma.businessSetting.findFirstOrThrow({ where: { key: key('nested') } })).businessId,
    ).toBe(BUSINESS_A.id);
    expect(
      (await prisma.featureFlag.findFirstOrThrow({ where: { key: key('nested-flag') } }))
        .businessId,
    ).toBe(BUSINESS_A.id);
  });

  it('nested update, updateMany, upsert, delete and deleteMany only touch A rows', async () => {
    await expect(
      asA.business.update({
        where: { id: BUSINESS_A.id },
        data: { settings: { update: { where: { id: bSetting.id }, data: { value: 'hacked' } } } },
      }),
    ).rejects.toMatchObject({ code: 'P2025' });
    await expect(
      asA.business.update({
        where: { id: BUSINESS_A.id },
        data: { settings: { delete: { id: bSetting.id } } },
      }),
      // P2017: "the records are not connected" (B's row is not a child of Business A).
    ).rejects.toMatchObject({ code: 'P2017' });
    expect(await snapshotB()).toHaveLength(2);

    await asA.business.update({
      where: { id: BUSINESS_A.id },
      data: {
        settings: {
          updateMany: { where: mine, data: { value: 'nested-update' } },
          upsert: {
            where: { id: bSetting.id },
            create: { key: key('nested-upsert'), value: 1 },
            update: { value: 'hacked' },
          },
        },
      },
    });
    expect((await snapshotB()).map((r) => r.value)).toEqual([{ owner: 'B' }, { owner: 'B' }]);

    await asA.business.update({
      where: { id: BUSINESS_A.id },
      data: { settings: { deleteMany: { key: { startsWith: `t-${run}-` } } } },
    });
    expect(
      await prisma.businessSetting.count({ where: { businessId: BUSINESS_A.id, ...mine } }),
    ).toBe(0);
    expect(await snapshotB()).toHaveLength(2);
  });

  it('nested writes with a foreign businessId in where or data throw', async () => {
    await expect(
      asA.business.update({
        where: { id: BUSINESS_A.id },
        data: {
          settings: { updateMany: { where: { businessId: BUSINESS_B.id }, data: { value: 1 } } },
        },
      }),
    ).rejects.toThrow(TenantIsolationError);
    await expect(
      asA.business.update({
        where: { id: BUSINESS_A.id },
        data: {
          settings: {
            // The nested input type has no businessId; an untyped caller could still send one.
            updateMany: { where: mine, data: { businessId: BUSINESS_B.id } as { value?: number } },
          },
        },
      }),
    ).rejects.toThrow(TenantIsolationError);
  });
});

describe('transactions', () => {
  it('interactive $transaction keeps the scope for reads and writes', async () => {
    const created = await asA.$transaction(async (tx) => {
      const rows = await tx.businessSetting.findMany({ where: mine });
      expect(rows.map((r) => r.businessId)).toEqual([BUSINESS_A.id]);
      expect(await tx.businessSetting.findUnique({ where: { id: bSetting.id } })).toBeNull();
      const updated = await tx.businessSetting.updateMany({ where: mine, data: { value: 'tx' } });
      expect(updated.count).toBe(1);
      return tx.businessSetting.create({
        data: { businessId: BUSINESS_A.id, key: key('tx-new'), value: 1 },
      });
    });
    expect(created.businessId).toBe(BUSINESS_A.id);
    expect((await snapshotB()).map((r) => r.value)).toEqual([{ owner: 'B' }, { owner: 'B' }]);
  });

  it('a wrong businessId inside an interactive transaction throws and rolls back', async () => {
    await expect(
      asA.$transaction(async (tx) => {
        await tx.businessSetting.create({
          data: { businessId: BUSINESS_A.id, key: key('tx-rolled-back'), value: 1 },
        });
        await tx.businessSetting.create({
          data: { businessId: BUSINESS_B.id, key: key('tx-evil'), value: 1 },
        });
      }),
    ).rejects.toThrow(TenantIsolationError);
    expect(await prisma.businessSetting.count({ where: { key: key('tx-rolled-back') } })).toBe(0);
    expect(await snapshotB()).toHaveLength(2);
  });

  it('batch $transaction([...]) keeps the scope', async () => {
    const [rows, count] = await asA.$transaction([
      asA.businessSetting.findMany({ where: mine }),
      asA.businessSetting.count({ where: mine }),
    ]);
    expect(rows.map((r) => r.businessId)).toEqual([BUSINESS_A.id]);
    expect(count).toBe(1);
  });

  it('raw SQL is refused inside an interactive transaction', async () => {
    await expect(
      asA.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT * FROM business_settings`;
      }),
    ).rejects.toThrow(TenantIsolationError);
  });
});

describe('what the tenant client does not offer', () => {
  /** The type hides these members; the runtime must refuse them too. */
  const untyped = asA as unknown as Record<string, unknown>;

  it('raw SQL methods throw', async () => {
    for (const method of ['$queryRaw', '$executeRaw'] as const) {
      const fn = untyped[method] as (s: TemplateStringsArray) => Promise<unknown>;
      await expect(
        fn.call(asA, Object.assign(['SELECT 1'], { raw: ['SELECT 1'] })),
      ).rejects.toThrow(TenantIsolationError);
    }
    for (const method of ['$queryRawUnsafe', '$executeRawUnsafe'] as const) {
      const fn = untyped[method] as (sql: string) => Promise<unknown>;
      await expect(fn.call(asA, 'SELECT * FROM business_settings')).rejects.toThrow(
        TenantIsolationError,
      );
    }
  });

  it('global tables throw', async () => {
    const delegate = untyped.platformSetting as { findMany(): Promise<unknown> };
    await expect(delegate.findMany()).rejects.toThrow(TenantIsolationError);
  });

  it('Business B sees only its own rows (the scope is symmetric)', async () => {
    const asB = forBusiness(prisma, BUSINESS_B.id);
    const rows = await asB.businessSetting.findMany({ where: mine });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.businessId === BUSINESS_B.id)).toBe(true);
  });
});
