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

  it('can create the pgvector extension and use the vector type', async () => {
    // Inside a transaction that is rolled back, so the test leaves the database unchanged.
    await client.query('BEGIN');
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS vector');
      const result = await client.query<{ distance: number }>(
        "SELECT '[1,2,3]'::vector <-> '[1,2,4]'::vector AS distance",
      );
      expect(result.rows[0]?.distance).toBe(1);
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('the readiness probe succeeds', async () => {
    const probe = createDatabaseProbe(databaseUrl);
    await expect(probe.check()).resolves.toBeUndefined();
    await probe.close();
  });
});
