/**
 * The raw Prisma client. INTERNAL to packages/db (CLAUDE.md rule 3): it is not exported from the
 * package entry point, and an ESLint rule stops other packages from importing Prisma or the
 * generated client. Business-owned data is read and written only through the tenant client.
 *
 * Prisma 7 talks to PostgreSQL through a driver adapter (@prisma/adapter-pg on node-postgres).
 * The app connects with the pooled DATABASE_URL; migrations use DIRECT_URL (prisma.config.ts, D8).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

export { PrismaClient };

/**
 * Encrypted columns that are never loaded unless the vault store asks for them (Prisma global omit;
 * Week 1 plan day 4; D13). The vault store opts in per query with `omit: { column: false }`.
 */
export const SECRET_OMIT = {
  secret: { ciphertext: true, iv: true, authTag: true, wrappedKey: true },
} as const;

/**
 * How long a transaction may wait for a free connection, and run, unless the call says otherwise. Prisma's own limits
 * (2 s and 5 s) fail healthy work when the database's disk stalls for a moment: that was the import test that failed
 * now and then (Week 5; a checkpoint forced by another suite held every write for up to 34 s).
 */
export const TRANSACTION_LIMITS = Object.freeze({ maxWait: 10_000, timeout: 15_000 });

export interface PrismaClientOptions {
  connectionString: string;
  /** Maximum connections in the pool. Default 10 (node-postgres default). */
  poolMax?: number;
  /** Time allowed to open a connection. Default 5000 ms. */
  connectionTimeoutMs?: number;
  /** Client-side timeout for each query. Default: none. */
  queryTimeoutMs?: number;
}

export function createPrismaClient(options: PrismaClientOptions): PrismaClient {
  const adapter = new PrismaPg(
    {
      connectionString: options.connectionString,
      max: options.poolMax ?? 10,
      connectionTimeoutMillis: options.connectionTimeoutMs ?? 5000,
      idleTimeoutMillis: 30_000,
      allowExitOnIdle: true,
      ...(options.queryTimeoutMs === undefined ? {} : { query_timeout: options.queryTimeoutMs }),
    },
    {
      // An idle connection can error when the server restarts; the next query reconnects.
      // Nothing is logged here: the error can carry connection details.
      onPoolError: () => undefined,
    },
  );
  return new PrismaClient({
    adapter,
    omit: SECRET_OMIT,
    transactionOptions: TRANSACTION_LIMITS,
    // Without the lines of code around the call. What is left of the arguments, packages/core takes out of logs.
    errorFormat: 'minimal',
  });
}
