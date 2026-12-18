/**
 * Integration tests against the real PostgreSQL (Docker locally, a service container in CI).
 * They fail, rather than skip, when the database is unreachable: Day 1 requires them to pass.
 */
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabaseProbe } from './index.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set. Start Docker (pnpm infra:up) and create .env from .env.example.`,
    );
  }
  return value;
}

const databaseUrl = requireEnv('DATABASE_URL');

describe('PostgreSQL (integration)', () => {
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });

  beforeAll(async () => {
    await client.connect();
  });

  afterAll(async () => {
    await client.end();
  });

  it('runs PostgreSQL 17 (same major version as Supabase, D8)', async () => {
    const result = await client.query<{ server_version_num: string }>('SHOW server_version_num');
    const version = Number(result.rows[0]?.server_version_num);
    expect(Math.floor(version / 10000)).toBe(17);
  });

  it('has pgvector in the extensions schema and can use the vector type there', async () => {
    // Day 8 migration: pgvector lives in `extensions` (as on Supabase); SQL names the schema.
    const placed = await client.query<{ schema: string }>(
      "SELECT n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'vector'",
    );
    expect(placed.rows[0]?.schema).toBe('extensions');
    const result = await client.query<{ distance: number }>(
      "SELECT '[1,2,3]'::extensions.vector OPERATOR(extensions.<->) '[1,2,4]'::extensions.vector AS distance",
    );
    expect(result.rows[0]?.distance).toBe(1);
  });

  it('the readiness probe succeeds', async () => {
    const probe = createDatabaseProbe(databaseUrl);
    await expect(probe.check()).resolves.toBeUndefined();
    await probe.close();
  });
});
