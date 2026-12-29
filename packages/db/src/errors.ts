/**
 * Classifies database errors for the API error handler, so code outside packages/db never imports
 * Prisma (CLAUDE.md rule 3).
 *
 * - not_found:   P2025 (the row to update or delete does not exist, or belongs to another business:
 *                the tenant client turns that into "not found", rule 4), P2017 (relation not connected).
 * - conflict:    P2002 (unique constraint), P2034 (transaction write conflict or serialization failure:
 *                the client may retry).
 * - unavailable: the database cannot be reached (connection refused, timeout, full pool, too many
 *                connections, a transaction out of time), from Prisma, the pg driver adapter or node-postgres itself.
 *                Reported as 503 SERVICE_UNAVAILABLE (D9).
 */
import { Prisma } from './generated/prisma/client.js';

export type DatabaseErrorKind = 'not_found' | 'conflict' | 'unavailable';

const NOT_FOUND_CODES = new Set(['P2025', 'P2017']);
const CONFLICT_CODES = new Set(['P2002', 'P2034']);
/**
 * Connection and pool problems (Prisma error reference: P1001, P1002, P1008, P1017, P2024), and P2028: a transaction
 * got no connection in time or ran out of time and was rolled back. A slow database, so: try again later.
 */
const UNAVAILABLE_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028']);

/** DriverAdapterError kinds (pg adapter) that mean "the database cannot be used right now". */
const UNAVAILABLE_ADAPTER_KINDS = new Set([
  'DatabaseNotReachable',
  'ConnectionClosed',
  'TooManyConnections',
  'SocketTimeout',
  'TlsConnectionError',
]);
/** SQLSTATEs: connection exceptions (class 08), too_many_connections, server shutting down / starting. */
const UNAVAILABLE_SQLSTATE = /^(08...|53300|57P0[123])$/;
/**
 * node-postgres pool and socket errors reach us as plain Errors (seen under load: a full pool or a
 * slow connect). Their messages are fixed strings in pg and pg-pool.
 */
const UNAVAILABLE_PG_MESSAGES = new Set([
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
  'Connection terminated unexpectedly',
  'Connection terminated',
]);
const UNAVAILABLE_SYSTEM_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
]);

function adapterCause(error: unknown): { kind?: unknown; originalCode?: unknown } | undefined {
  if (!(error instanceof Error) || error.name !== 'DriverAdapterError') return undefined;
  const cause: unknown = error.cause;
  return typeof cause === 'object' && cause !== null ? cause : undefined;
}

function isUnavailable(error: unknown): boolean {
  const cause = adapterCause(error);
  if (cause !== undefined) {
    return (
      (typeof cause.kind === 'string' && UNAVAILABLE_ADAPTER_KINDS.has(cause.kind)) ||
      (typeof cause.originalCode === 'string' && UNAVAILABLE_SQLSTATE.test(cause.originalCode))
    );
  }
  if (!(error instanceof Error) || error.constructor !== Error) return false;
  const code = (error as { code?: unknown }).code;
  return (
    UNAVAILABLE_PG_MESSAGES.has(error.message) ||
    (typeof code === 'string' && UNAVAILABLE_SYSTEM_CODES.has(code))
  );
}

export function classifyDatabaseError(error: unknown): DatabaseErrorKind | undefined {
  if (isTransactionConflict(error)) return 'conflict';
  if (isUnavailable(error)) return 'unavailable';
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
  const cause = adapterCause(error);
  if (cause === undefined) return false;
  const { kind, originalCode } = cause;
  return (
    kind === 'TransactionWriteConflict' ||
    (typeof originalCode === 'string' && CONFLICT_SQLSTATES.has(originalCode))
  );
}
