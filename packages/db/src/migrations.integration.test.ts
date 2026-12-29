/**
 * Migrations apply cleanly to an empty database (Week 1 plan day 2, "done when"), and the result
 * matches the schema files. Creates a throwaway database, runs `prisma migrate deploy` against it,
 * checks the conventions in the real catalog, then drops it.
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

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
const databaseName = `mos_migrate_test_${randomBytes(4).toString('hex')}`;
const emptyUrl = (() => {
  const url = new URL(databaseUrl);
  url.pathname = `/${databaseName}`;
  return url.toString();
})();

function prisma(args: string[]) {
  return spawnSync(process.execPath, [prismaCli, ...args], {
    cwd: packageDir,
    env: { ...process.env, DIRECT_URL: emptyUrl },
    encoding: 'utf8',
    timeout: 120_000,
  });
}

let admin: Client;
let db: Client | undefined;

beforeAll(async () => {
  admin = new Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${databaseName}`);
}, 30_000);

afterAll(async () => {
  await db?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
}, 180_000);

describe('migrations', () => {
  it('apply cleanly to an empty database', () => {
    const result = prisma(['migrate', 'deploy']);
    expect(result.status, result.stdout + result.stderr).toBe(0);
  }, 180_000);

  it('leave no difference between the schema files and the database', () => {
    const result = prisma([
      'migrate',
      'diff',
      '--from-config-datasource',
      '--to-schema',
      'prisma/schema',
      '--exit-code',
    ]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
  }, 180_000);

  it('create the conventions in the catalog: uuid ids, timestamptz, vector, business_id first', async () => {
    db = new Client({ connectionString: emptyUrl });
    await db.connect();

    const extension = await db.query("SELECT 1 FROM pg_extension WHERE extname = 'vector'");
    expect(extension.rowCount).toBe(1);

    const columns = await db.query<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name IN ('id', 'business_id', 'created_at', 'updated_at')
          AND table_name <> '_prisma_migrations'`,
    );
    expect(columns.rows.length).toBeGreaterThan(0);
    for (const column of columns.rows) {
      const where = `${column.table_name}.${column.column_name}`;
      if (column.column_name === 'id' || column.column_name === 'business_id') {
        expect(column.data_type, where).toBe('uuid');
      } else {
        expect(column.data_type, where).toBe('timestamp with time zone');
      }
    }

    const notNull = await db.query<{ table_name: string; is_nullable: string }>(
      `SELECT table_name, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'business_id'`,
    );
    expect(notNull.rows.length).toBeGreaterThan(0);
    for (const row of notNull.rows) expect(row.is_nullable, row.table_name).toBe('NO');

    // Every index on a business-owned table (except its primary key) starts with business_id. The one exception (D38):
    // one holder per web address across all businesses.
    const indexes = await db.query<{ table: string; index: string; first_column: string }>(
      `SELECT t.relname AS table, i.relname AS index, a.attname AS first_column
         FROM pg_index x
         JOIN pg_class t ON t.oid = x.indrelid
         JOIN pg_class i ON i.oid = x.indexrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = x.indkey[0]
        WHERE n.nspname = 'public' AND NOT x.indisprimary
          AND EXISTS (SELECT 1 FROM pg_attribute b
                       WHERE b.attrelid = t.oid AND b.attname = 'business_id' AND NOT b.attisdropped)`,
    );
    expect(indexes.rows.length).toBeGreaterThan(0);
    for (const row of indexes.rows) {
      const expected =
        row.index === 'domain_claims_one_holder_per_domain' ? 'domain' : 'business_id';
      expect(row.first_column, `${row.table}: ${row.index}`).toBe(expected);
    }

    // Every business_id has a foreign key to businesses.
    const missingFk = await db.query<{ table_name: string }>(
      `SELECT c.table_name FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.column_name = 'business_id'
          AND NOT EXISTS (
            SELECT 1 FROM pg_constraint k
              JOIN pg_class t ON t.oid = k.conrelid
              JOIN pg_class r ON r.oid = k.confrelid
             WHERE k.contype = 'f' AND t.relname = c.table_name AND r.relname = 'businesses')`,
    );
    expect(missingFk.rows).toEqual([]);

    // D12: a foreign key between two business-owned tables is (business_id, x) -> (business_id, id).
    const plainFks = await db.query<{ constraint: string; columns: string; refs: string }>(
      `SELECT k.conname AS constraint,
              (SELECT string_agg(a.attname, ',' ORDER BY u.ord) FROM unnest(k.conkey) WITH ORDINALITY u(n, ord)
                 JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n) AS columns,
              (SELECT string_agg(a.attname, ',' ORDER BY u.ord) FROM unnest(k.confkey) WITH ORDINALITY u(n, ord)
                 JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = u.n) AS refs
         FROM pg_constraint k
         JOIN pg_class t ON t.oid = k.conrelid
         JOIN pg_class r ON r.oid = k.confrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE k.contype = 'f' AND n.nspname = 'public' AND r.relname <> 'businesses'
          AND EXISTS (SELECT 1 FROM pg_attribute b WHERE b.attrelid = t.oid AND b.attname = 'business_id' AND NOT b.attisdropped)
          AND EXISTS (SELECT 1 FROM pg_attribute b WHERE b.attrelid = r.oid AND b.attname = 'business_id' AND NOT b.attisdropped)`,
    );
    for (const fk of plainFks.rows) {
      expect(fk.columns.split(',')[0], fk.constraint).toBe('business_id');
      expect(fk.columns.split(',').length, fk.constraint).toBe(2);
      expect(fk.refs, fk.constraint).toBe('business_id,id');
    }
  });
});
