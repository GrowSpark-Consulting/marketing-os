/**
 * @marketing-os/db: the only package allowed to talk to PostgreSQL directly (CLAUDE.md rule 3).
 *
 * Day 1: a readiness probe built on node-postgres. Day 2 adds Prisma (multi-file schema in
 * prisma/schema/), the tenant-scoped client `forBusiness(businessId)` and the import guard, and
 * moves this probe onto the Prisma client.
 */
import { Pool } from 'pg';

export interface DatabaseProbe {
  /** Resolves when `SELECT 1` succeeds within the timeout; rejects otherwise. */
  check(): Promise<void>;
  close(): Promise<void>;
}

export interface DatabaseProbeOptions {
  /** Maximum time for connecting and running the check. Default 2000 ms. */
  timeoutMs?: number;
}

export function createDatabaseProbe(
  connectionString: string,
  options: DatabaseProbeOptions = {},
): DatabaseProbe {
  const timeoutMs = options.timeoutMs ?? 2000;
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
    idleTimeoutMillis: 30_000,
    allowExitOnIdle: true,
  });
  // An idle client can error when the server restarts; the next check reconnects.
  pool.on('error', () => undefined);

  return {
    async check() {
      await pool.query('SELECT 1');
    },
    async close() {
      await pool.end();
    },
  };
}
