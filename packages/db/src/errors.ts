/**
 * Classifies database errors for the API error handler, so code outside packages/db never imports
 * Prisma (CLAUDE.md rule 3).
 *
 * - not_found:   P2025 (the row to update or delete does not exist, or belongs to another business:
 *                the tenant client turns that into "not found", rule 4), P2017 (relation not connected).
 * - conflict:    P2002 (unique constraint), P2034 (transaction write conflict or serialization failure:
 *                the client may retry).
 * - unavailable: the database cannot be reached (connection refused, timeout, too many connections).
 *                Reported as 503 SERVICE_UNAVAILABLE (D9).
 */
import { Prisma } from './generated/prisma/client.js';

export type DatabaseErrorKind = 'not_found' | 'conflict' | 'unavailable';

const NOT_FOUND_CODES = new Set(['P2025', 'P2017']);
const CONFLICT_CODES = new Set(['P2002', 'P2034']);
/** Connection and pool problems (Prisma error reference: P1001, P1002, P1008, P1017, P2024). */
const UNAVAILABLE_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024']);

export function classifyDatabaseError(error: unknown): DatabaseErrorKind | undefined {
  if (isTransactionConflict(error)) return 'conflict';
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (NOT_FOUND_CODES.has(error.code)) return 'not_found';
    if (CONFLICT_CODES.has(error.code)) return 'conflict';
    if (UNAVAILABLE_CODES.has(error.code)) return 'unavailable';
    return undefined;
  }
  if (error instanceof Prisma.PrismaClientInitializationError) return 'unavailable';
  return undefined;
}

/** PostgreSQL serialization_failure and deadlock_detected. */
const CONFLICT_SQLSTATES = new Set(['40001', '40P01']);

/**
 * A serializable transaction lost a race with another one (write conflict or deadlock): Prisma's
 * P2034, or, with the pg driver adapter, a DriverAdapterError whose cause is
 * `{ kind: 'TransactionWriteConflict', originalCode: '40001' }` (seen when the conflict surfaces
 * at COMMIT). Retrying the whole transaction is safe.
 */
export function isTransactionConflict(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2034';
  if (!(error instanceof Error) || error.name !== 'DriverAdapterError') return false;
  const cause: unknown = error.cause;
  if (typeof cause !== 'object' || cause === null) return false;
  const { kind, originalCode } = cause as { kind?: unknown; originalCode?: unknown };
  return (
    kind === 'TransactionWriteConflict' ||
    (typeof originalCode === 'string' && CONFLICT_SQLSTATES.has(originalCode))
  );
}
