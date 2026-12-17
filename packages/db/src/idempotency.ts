/**
 * Idempotency-Key storage (Week 1 plan day 6; D15). A create or send request with an
 * `Idempotency-Key` header claims the key first; the response it ends with is stored for 24 hours,
 * and a repeat of the same request gets that response again instead of running twice.
 *
 * Two stores with the same behaviour:
 * - businessIdempotencyStore(db): business routes, table `idempotency_keys`, through the tenant
 *   client (the key belongs to the business and to the user who sent it).
 * - the user store (database.userIdempotency): routes that run before any business exists
 *   (POST /businesses, POST /invitations/accept), global table `user_idempotency_keys`, always
 *   filtered by the signed-in user's ID. INTERNAL raw-client code, like the identity store.
 *
 * claim(): one of
 * - `claimed`: first use (or the previous use expired, or crashed and its lock ran out): run the
 *   request, then `complete` (2xx) or `release` (anything else, so the client can retry).
 * - `replay`: the same request already finished: send the stored status and body.
 * - `mismatch`: the key was used for a different request (method, path or body): 409 CONFLICT.
 * - `in_progress`: the first request with this key is still running: 409 CONFLICT, retry later.
 */
import type { PrismaClient } from './client.js';
import { Prisma } from './generated/prisma/client.js';
import type { TenantClient } from './tenant.js';

/** How long a stored response is replayed (Week 1 plan day 6). */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
/** How long a running request holds its key; after that a retry may take it over. */
export const IDEMPOTENCY_LOCK_MS = 60 * 1000;

export type IdempotencyClaim =
  | { kind: 'claimed'; id: string }
  | { kind: 'replay'; status: number; body: unknown }
  | { kind: 'mismatch' }
  | { kind: 'in_progress' };

export interface IdempotencyStore {
  claim(key: string, fingerprint: string, now: Date): Promise<IdempotencyClaim>;
  /** Stores the finished response. `body` is the parsed JSON body, or null (e.g. 204). */
  complete(id: string, status: number, body: unknown): Promise<void>;
  /** Frees the key after a failed request, so the client can retry with it. */
  release(id: string): Promise<void>;
}

interface StoredKey {
  id: string;
  fingerprint: string;
  responseStatus: number | null;
  responseBody: unknown;
  lockedUntil: Date;
  expiresAt: Date;
}

const SELECT = {
  id: true,
  fingerprint: true,
  responseStatus: true,
  responseBody: true,
  lockedUntil: true,
  expiresAt: true,
} as const;

/** The table operations both stores need, written once per table below. */
interface KeyTable {
  create(fingerprint: string, now: Date): Promise<{ id: string }>;
  find(): Promise<StoredKey | null>;
  /** Restarts the row for a new request if it still matches `where`; true when it did. */
  restart(row: StoredKey, fingerprint: string, now: Date, expired: boolean): Promise<boolean>;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function freshTimes(now: Date) {
  return {
    lockedUntil: new Date(now.getTime() + IDEMPOTENCY_LOCK_MS),
    expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
  };
}

/** Stored as `{ body }` so a response without a body (204) is still a JSON value. */
function wrap(body: unknown): Prisma.InputJsonValue {
  return { body: (body ?? null) as Prisma.InputJsonValue | null };
}

function unwrap(stored: unknown): unknown {
  return typeof stored === 'object' && stored !== null && 'body' in stored ? stored.body : null;
}

async function claimIn(table: KeyTable, fingerprint: string, now: Date): Promise<IdempotencyClaim> {
  // Two attempts: a row that vanished or changed between our reads is looked at once more.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const row = await table.create(fingerprint, now);
      return { kind: 'claimed', id: row.id };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    const row = await table.find();
    if (row === null) continue;
    const expired = row.expiresAt <= now;
    if (!expired && row.fingerprint !== fingerprint) return { kind: 'mismatch' };
    if (!expired && row.responseStatus !== null) {
      return { kind: 'replay', status: row.responseStatus, body: unwrap(row.responseBody) };
    }
    if (!expired && row.lockedUntil > now) return { kind: 'in_progress' };
    // Expired, or the first request crashed and its lock ran out: take the key over.
    if (await table.restart(row, fingerprint, now, expired)) return { kind: 'claimed', id: row.id };
  }
  return { kind: 'in_progress' };
}

/** Business routes: `idempotency_keys` through the tenant client of the current business. */
export function businessIdempotencyStore(
  db: TenantClient,
  businessId: string,
  userId: string,
): IdempotencyStore {
  return {
    claim(key, fingerprint, now) {
      return claimIn(
        {
          create: (fp, at) =>
            db.idempotencyKey.create({
              data: { businessId, userId, key, fingerprint: fp, ...freshTimes(at) },
              select: { id: true },
            }),
          find: () => db.idempotencyKey.findFirst({ where: { userId, key }, select: SELECT }),
          restart: async (row, fp, at, expired) => {
            const result = await db.idempotencyKey.updateMany({
              where: expired
                ? { id: row.id, expiresAt: row.expiresAt }
                : { id: row.id, lockedUntil: row.lockedUntil, responseStatus: null },
              data: {
                fingerprint: fp,
                responseStatus: null,
                responseBody: Prisma.DbNull,
                ...freshTimes(at),
              },
            });
            return result.count === 1;
          },
        },
        fingerprint,
        now,
      );
    },
    async complete(id, status, body) {
      await db.idempotencyKey.updateMany({
        where: { id, userId },
        data: { responseStatus: status, responseBody: wrap(body) },
      });
    },
    async release(id) {
      await db.idempotencyKey.deleteMany({ where: { id, userId, responseStatus: null } });
    },
  };
}

/** User routes (no business yet): `user_idempotency_keys`, global, always filtered by user. */
export interface UserIdempotencyStore {
  forUser(userId: string): IdempotencyStore;
}

export function createUserIdempotencyStore(prisma: PrismaClient): UserIdempotencyStore {
  return {
    forUser(userId) {
      return {
        claim(key, fingerprint, now) {
          return claimIn(
            {
              create: (fp, at) =>
                prisma.userIdempotencyKey.create({
                  data: { userId, key, fingerprint: fp, ...freshTimes(at) },
                  select: { id: true },
                }),
              find: () =>
                prisma.userIdempotencyKey.findUnique({
                  where: { userId_key: { userId, key } },
                  select: SELECT,
                }),
              restart: async (row, fp, at, expired) => {
                const result = await prisma.userIdempotencyKey.updateMany({
                  where: expired
                    ? { id: row.id, userId, expiresAt: row.expiresAt }
                    : { id: row.id, userId, lockedUntil: row.lockedUntil, responseStatus: null },
                  data: {
                    fingerprint: fp,
                    responseStatus: null,
                    responseBody: Prisma.DbNull,
                    ...freshTimes(at),
                  },
                });
                return result.count === 1;
              },
            },
            fingerprint,
            now,
          );
        },
        async complete(id, status, body) {
          await prisma.userIdempotencyKey.updateMany({
            where: { id, userId },
            data: { responseStatus: status, responseBody: wrap(body) },
          });
        },
        async release(id) {
          await prisma.userIdempotencyKey.deleteMany({
            where: { id, userId, responseStatus: null },
          });
        },
      };
    },
  };
}
