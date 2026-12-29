/**
 * D10 (day 7): the migration `day7_revoke_data_api_grants` leaves Supabase's Data API roles (anon,
 * authenticated, service_role) without any privilege on our tables, now and for tables created later.
 *
 * Locally and in CI those roles do not exist, so the migration is a no-op there. This test creates
 * them (NOLOGIN, no privileges; they stay in the local cluster, which is harmless), reproduces
 * Supabase's default grants on a throwaway database, applies every migration, and checks the catalog.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === '') {
  throw new Error('DATABASE_URL is not set. Start Docker (pnpm infra:up) and create .env.');
}

const DATA_API_ROLES = ['anon', 'authenticated', 'service_role'] as const;
const packageDir = fileURLToPath(new URL('..', import.meta.url));
const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
const databaseName = `mos_grants_test_${randomBytes(4).toString('hex')}`;
const testUrl = (() => {
  const url = new URL(databaseUrl);
  url.pathname = `/${databaseName}`;
  return url.toString();
})();

let admin: Client;
let db: Client;

beforeAll(async () => {
  admin = new Client({ connectionString: databaseUrl });
  await admin.connect();
  for (const role of DATA_API_ROLES) {
    try {
      await admin.query(`CREATE ROLE ${role} NOLOGIN`);
    } catch (error) {
      // Already there (an earlier run, or another test file at the same moment).
      if ((error as { code?: string }).code !== '42710') throw error;
    }
  }
  await admin.query(`CREATE DATABASE ${databaseName}`);
  db = new Client({ connectionString: testUrl });
  await db.connect();
  // What Supabase does for the role that creates tables: every privilege to the Data API roles.
  await db.query(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${DATA_API_ROLES.join(', ')}`,
  );
  await db.query(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO ${DATA_API_ROLES.join(', ')}`,
  );
  await db.query(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO ${DATA_API_ROLES.join(', ')}`,
  );
}, 30_000);

afterAll(async () => {
  await db.end();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
}, 180_000);

async function grantsToDataApiRoles(): Promise<string[]> {
  const result = await db.query<{ grant: string }>(
    `SELECT grantee || ' ' || privilege_type || ' ' || table_name AS grant
       FROM information_schema.role_table_grants
      WHERE table_schema = 'public' AND grantee = ANY($1)
     UNION ALL
     SELECT grantee || ' ' || privilege_type || ' ' || routine_name
       FROM information_schema.role_routine_grants
      WHERE routine_schema = 'public' AND grantee = ANY($1)`,
    [DATA_API_ROLES],
  );
  return result.rows.map((row) => row.grant);
}

describe('day7_revoke_data_api_grants (D10)', () => {
  it('apply every migration with Supabase-style default grants in place', () => {
    const result = spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
      cwd: packageDir,
      env: { ...process.env, DIRECT_URL: testUrl },
      encoding: 'utf8',
      timeout: 120_000,
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
  }, 180_000);

  it('leaves the Data API roles no privilege on any table or function', async () => {
    const tables = await db.query(
      `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`,
    );
    expect((tables.rows[0] as { n: number }).n).toBeGreaterThan(5);
    expect(await grantsToDataApiRoles()).toEqual([]);
  });

  it('gives tables created later no privilege either (default privileges revoked)', async () => {
    await db.query('CREATE TABLE later_table (id int)');
    await db.query('CREATE FUNCTION later_function() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$');
    expect(await grantsToDataApiRoles()).toEqual([]);
    const acl = await db.query(
      `SELECT count(*)::int AS n
         FROM pg_default_acl d, aclexplode(d.defaclacl) a
        WHERE d.defaclnamespace = 'public'::regnamespace
          AND a.grantee IN (SELECT oid FROM pg_roles WHERE rolname = ANY($1))`,
      [DATA_API_ROLES],
    );
    expect((acl.rows[0] as { n: number }).n).toBe(0);
  });
});
