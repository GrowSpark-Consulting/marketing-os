/**
 * @marketing-os/db: the only package allowed to talk to PostgreSQL directly (CLAUDE.md rule 3).
 *
 * Prisma 7 with a multi-file schema in prisma/schema/ (a-*.prisma: Developer A, b-*.prisma:
 * Developer B). The raw Prisma client stays inside this package.
 */
import { createPrismaClient } from './client.js';

export interface DatabaseProbe {
  /** Resolves when `SELECT 1` succeeds within the timeout; rejects otherwise. */
  check(): Promise<void>;
  close(): Promise<void>;
}

export interface DatabaseProbeOptions {
  /** Maximum time for connecting and running the check. Default 2000 ms. */
  timeoutMs?: number;
}

/**
 * Readiness probe for /api/v1/ready. It has its own one-connection Prisma client so that a busy
 * application pool cannot hide a database outage, and a hanging database cannot block the probe
 * beyond the timeout.
 */
export function createDatabaseProbe(
  connectionString: string,
  options: DatabaseProbeOptions = {},
): DatabaseProbe {
  const timeoutMs = options.timeoutMs ?? 2000;
  const prisma = createPrismaClient({
    connectionString,
    poolMax: 1,
    connectionTimeoutMs: timeoutMs,
    queryTimeoutMs: timeoutMs,
  });

  return {
    async check() {
      await prisma.$queryRaw`SELECT 1`;
    },
    async close() {
      await prisma.$disconnect();
    },
  };
}
