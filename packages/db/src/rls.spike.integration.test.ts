/**
 * Row-level security spike (Week 1 plan day 2; result in docs/decisions/D10-row-level-security.md).
 *
 * Runs in a scratch schema (rls_spike) with copies of businesses and business_settings, so the real
 * migrations are untouched. Two non-superuser roles are created for the test:
 *   mos_rls_owner  owns the tables (like the role that runs migrations)
 *   mos_rls_app    has only SELECT/INSERT/UPDATE/DELETE (a dedicated runtime role)
 * The policy reads the business ID from a transaction-local setting:
 *   set_config('app.current_business_id', <id>, true)   -- same as SET LOCAL
 *
 * Needs a superuser connection (Docker locally, the CI service container). Kept as a regression
 * test so the documented behaviour stays true when PostgreSQL or Prisma is upgraded.
 */
import { randomBytes } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from './client.js';
import { BUSINESS_A, BUSINESS_B } from './seed-businesses.js';
import { forBusiness } from './tenant.js';

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === '') {
  throw new Error('DATABASE_URL is not set. Start Docker (pnpm infra:up) and create .env.');
}

const SCHEMA = 'rls_spike';
const OWNER = 'mos_rls_owner';
const APP = 'mos_rls_app';
const password = randomBytes(18).toString('hex');

function urlFor(role: string): string {
  const url = new URL(databaseUrl as string);
  url.username = role;
  url.password = password;
  return url.toString();
}

const POLICY_ID = `NULLIF(current_setting('app.current_business_id', true), '')::uuid`;

/** Every client opened, in order (the superuser first), so afterAll can clean up after a failure. */
const opened: Client[] = [];

async function connect(connectionString: string): Promise<Client> {
  const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
  await client.connect();
  opened.push(client);
  return client;
}

async function countSettings(client: Client): Promise<number> {
  const result = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM ${SCHEMA}.business_settings`,
  );
  return Number(result.rows[0]?.n);
}

/** Runs fn in a transaction with the business set transaction-locally (SET LOCAL). */
async function asBusiness<T>(client: Client, businessId: string, fn: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    await client.query(`SELECT set_config('app.current_business_id', $1, true)`, [businessId]);
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

let admin: Client;
let app: Client;
let owner: Client;

beforeAll(async () => {
  admin = await connect(databaseUrl);
  const isSuperuser = await admin.query<{ rolsuper: boolean }>(
    'SELECT rolsuper FROM pg_roles WHERE rolname = current_user',
  );
  expect(isSuperuser.rows[0]?.rolsuper, 'the spike needs a superuser connection').toBe(true);

  for (const role of [OWNER, APP]) {
    await admin.query(
      `DO $$ BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN
           CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
         END IF;
       END $$`,
    );
    await admin.query(`ALTER ROLE ${role} PASSWORD '${password}'`);
  }

  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${OWNER}`);
  for (const table of ['businesses', 'business_settings']) {
    await admin.query(`CREATE TABLE ${SCHEMA}.${table} (LIKE public.${table} INCLUDING ALL)`);
    await admin.query(`ALTER TABLE ${SCHEMA}.${table} OWNER TO ${OWNER}`);
  }
  await admin.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${APP}`);
  await admin.query(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${APP}`,
  );

  await admin.query(`ALTER TABLE ${SCHEMA}.business_settings ENABLE ROW LEVEL SECURITY`);
  await admin.query(
    `CREATE POLICY tenant_isolation ON ${SCHEMA}.business_settings
       USING (business_id = ${POLICY_ID}) WITH CHECK (business_id = ${POLICY_ID})`,
  );
  await admin.query(`ALTER TABLE ${SCHEMA}.businesses ENABLE ROW LEVEL SECURITY`);
  await admin.query(
    `CREATE POLICY tenant_isolation ON ${SCHEMA}.businesses
       USING (id = ${POLICY_ID}) WITH CHECK (id = ${POLICY_ID})`,
  );

  // Seed as the superuser (superusers bypass RLS). IDs are given: raw SQL has no uuid(7) default.
  for (const business of [BUSINESS_A, BUSINESS_B]) {
    await admin.query(`INSERT INTO ${SCHEMA}.businesses (id, name, slug) VALUES ($1, $2, $3)`, [
      business.id,
      business.name,
      business.slug,
    ]);
  }
  await admin.query(
    `INSERT INTO ${SCHEMA}.business_settings (id, business_id, key, value) VALUES
       (gen_random_uuid(), $1, 'a1', '1'), (gen_random_uuid(), $1, 'a2', '2'),
       (gen_random_uuid(), $2, 'b1', '3')`,
    [BUSINESS_A.id, BUSINESS_B.id],
  );

  app = await connect(urlFor(APP));
  owner = await connect(urlFor(OWNER));
});

afterAll(async () => {
  const [superuser, ...others] = opened;
  for (const client of others) await client.end();
  if (superuser !== undefined) {
    await superuser.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    for (const role of [APP, OWNER]) {
      await superuser.query(`DROP OWNED BY ${role}`).catch(() => undefined);
      await superuser.query(`DROP ROLE IF EXISTS ${role}`);
    }
    await superuser.end();
  }
});

describe('RLS with a non-owner runtime role (mos_rls_app)', () => {
  it('sees nothing when no business is set (fails closed)', async () => {
    expect(await countSettings(app)).toBe(0);
  });

  it('sees only the business set with SET LOCAL, and the setting ends with the transaction', async () => {
    expect(await asBusiness(app, BUSINESS_A.id, () => countSettings(app))).toBe(2);
    expect(await asBusiness(app, BUSINESS_B.id, () => countSettings(app))).toBe(1);
    // Transaction-local: nothing leaks to the next transaction on the same (pooled) connection.
    expect(await countSettings(app)).toBe(0);
  });

  it("cannot insert a row for another business (WITH CHECK) or touch the other business's rows", async () => {
    await expect(
      asBusiness(app, BUSINESS_A.id, () =>
        app.query(
          `INSERT INTO ${SCHEMA}.business_settings (id, business_id, key, value)
           VALUES (gen_random_uuid(), $1, 'evil', '0')`,
          [BUSINESS_B.id],
        ),
      ),
    ).rejects.toThrow(/row-level security/);

    const updated = await asBusiness(app, BUSINESS_A.id, () =>
      app.query(`UPDATE ${SCHEMA}.business_settings SET value = '"x"' WHERE business_id = $1`, [
        BUSINESS_B.id,
      ]),
    );
    expect(updated.rowCount).toBe(0);
    const deleted = await asBusiness(app, BUSINESS_A.id, () =>
      app.query(`DELETE FROM ${SCHEMA}.business_settings WHERE key = 'b1'`),
    );
    expect(deleted.rowCount).toBe(0);
  });

  it('the tenant root (businesses) is limited to the current business too', async () => {
    const rows = await asBusiness(app, BUSINESS_A.id, () =>
      app.query<{ id: string }>(`SELECT id FROM ${SCHEMA}.businesses`),
    );
    expect(rows.rows.map((r) => r.id)).toEqual([BUSINESS_A.id]);
  });
});

describe('RLS and the table owner', () => {
  it('the table owner skips RLS unless FORCE ROW LEVEL SECURITY is set', async () => {
    expect(await countSettings(owner)).toBe(3);

    await admin.query(`ALTER TABLE ${SCHEMA}.business_settings FORCE ROW LEVEL SECURITY`);
    try {
      expect(await countSettings(owner)).toBe(0);
      expect(await asBusiness(owner, BUSINESS_A.id, () => countSettings(owner))).toBe(2);
    } finally {
      await admin.query(`ALTER TABLE ${SCHEMA}.business_settings NO FORCE ROW LEVEL SECURITY`);
    }
  });

  it('a superuser (or a BYPASSRLS role) skips RLS even with FORCE', async () => {
    await admin.query(`ALTER TABLE ${SCHEMA}.business_settings FORCE ROW LEVEL SECURITY`);
    try {
      expect(await countSettings(admin)).toBe(3);
    } finally {
      await admin.query(`ALTER TABLE ${SCHEMA}.business_settings NO FORCE ROW LEVEL SECURITY`);
    }
  });
});

describe('RLS together with Prisma and the tenant client', () => {
  it('works per transaction: set the business with set_config(…, true), then query', async () => {
    const prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: urlFor(APP), max: 2 }, { schema: SCHEMA }),
    });
    try {
      const asA = forBusiness(prisma, BUSINESS_A.id);

      // Without the setting, RLS returns nothing even through the tenant client.
      expect(await asA.businessSetting.count()).toBe(0);

      const keys = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_business_id', ${BUSINESS_A.id}, true)`;
        const rows = await tx.businessSetting.findMany({ orderBy: { key: 'asc' } });
        return rows.map((row) => row.key);
      });
      expect(keys).toEqual(['a1', 'a2']);

      // A tenant-client transaction does not set the RLS variable by itself (and refuses raw SQL),
      // so adopting RLS means packages/db must run set_config on each transaction (see D10).
      const count = await asA.$transaction((tx) => tx.businessSetting.count());
      expect(count).toBe(0);
    } finally {
      await prisma.$disconnect();
    }
  });
});
