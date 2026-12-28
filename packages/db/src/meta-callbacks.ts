/**
 * The Meta callback store (Week 2 plan day 13; D23): Meta's deauthorise and data-deletion callbacks
 * arrive for a Meta user, not a business, so finding the affected connections is a read across
 * businesses. Like the outbox relay (day 5) it is a narrow subpath, `@marketing-os/db/meta-callbacks`,
 * which ESLint and the import guard allow in apps/api and apps/worker only.
 *
 * What it reads across businesses: only `(business_id, id)` of Meta connections that are not yet
 * disconnected and whose `external_user_ids` hold the user. Everything else about those businesses
 * is done by one job per business, in that business's context (tenant client).
 *
 * `meta_data_deletions` is global (docs/global-tables.md) and holds no personal data: Meta's user ID
 * only as a SHA-256 hash.
 */
import { createHash } from 'node:crypto';
import { databaseClientOf, type Database } from './database.js';
import type { MetaDataDeletionKind, MetaDataDeletionStatus } from './generated/prisma/enums.js';

export interface AffectedConnection {
  businessId: string;
  connectionId: string;
}

export interface RecordedDeletion {
  deletionId: string;
  confirmationCode: string;
  status: MetaDataDeletionStatus;
  /** False when the same request arrived before: nothing new to queue (`affected` is empty). */
  created: boolean;
  /** The connections to disconnect, one job each. Empty for a repeat. */
  affected: AffectedConnection[];
}

export interface DeletionStatus {
  status: MetaDataDeletionStatus;
  receivedAt: Date;
  completedAt: Date | null;
}

/** Who and which request, as hashes: what a hub passes on instead of Meta's user ID (day 22). */
export interface HashedRequest {
  requestHash: string;
  userHash: string;
}

export type RecordDeletionInput = {
  kind: MetaDataDeletionKind;
  /** Day 22, on a forwarder hub: the other deployments, which are told in the same transaction. */
  spokes?: readonly string[];
  /** A new confirmation code (DATA_DELETION_CODE_PATTERN), used only if the request is new. */
  newConfirmationCode: string;
} & (
  | {
      /** Meta's app-scoped user ID from the verified signed_request. Hashed before it is stored. */
      externalUserId: string;
      /** The signed_request's `issued_at` (seconds), part of "the same request". */
      issuedAt: number;
    }
  | HashedRequest
);

export interface MetaCallbackStore {
  /** Records the request once (same kind + user + issued_at → same row and code). */
  recordRequest(input: RecordDeletionInput): Promise<RecordedDeletion>;
  /** The public status page: done when it is done here and on every deployment told. Null: unknown code. */
  findByCode(confirmationCode: string): Promise<DeletionStatus | null>;
  /** One affected business is done; the request is `completed` when none is left. */
  markBusinessDone(deletionId: string, now: Date): Promise<void>;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Meta's IDs are digits; anything else matches nothing. */
const META_ID = /^\d{1,32}$/;

export function createMetaCallbackStore(database: Database): MetaCallbackStore {
  const prisma = databaseClientOf(database);

  async function connectionsOf(externalUserId: string): Promise<AffectedConnection[]> {
    if (!META_ID.test(externalUserId)) return [];
    const rows = await prisma.connectedAccount.findMany({
      where: {
        provider: 'meta',
        status: { not: 'disconnected' },
        externalUserIds: { has: externalUserId },
      },
      select: { businessId: true, id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => ({ businessId: row.businessId, connectionId: row.id }));
  }
  /** The same by the hash of the ID: a forwarded request does not name the person. */
  async function connectionsOfHash(userHash: string): Promise<AffectedConnection[]> {
    const rows = await prisma.$queryRaw<{ business_id: string; id: string }[]>`
      SELECT business_id, id FROM connected_accounts
      WHERE provider = 'meta' AND status <> 'disconnected' AND EXISTS (
        SELECT 1 FROM unnest(external_user_ids) AS u(id)
        WHERE encode(sha256(convert_to(u.id, 'UTF8')), 'hex') = ${userHash}
      )
      ORDER BY id`;
    return rows.map((row) => ({ businessId: row.business_id, connectionId: row.id }));
  }

  return {
    async recordRequest(input) {
      const direct = 'externalUserId' in input;
      const { requestHash, userHash } = direct
        ? {
            requestHash: sha256(`${input.kind}:${input.externalUserId}:${String(input.issuedAt)}`),
            userHash: sha256(input.externalUserId),
          }
        : input;
      const existing = await prisma.metaDataDeletion.findUnique({
        where: { requestHash },
        select: { id: true, confirmationCode: true, status: true },
      });
      if (existing !== null) {
        return {
          deletionId: existing.id,
          confirmationCode: existing.confirmationCode,
          status: existing.status,
          created: false,
          affected: [],
        };
      }
      const affected = direct
        ? await connectionsOf(input.externalUserId)
        : await connectionsOfHash(userHash);
      try {
        const row = await prisma.metaDataDeletion.create({
          data: {
            kind: input.kind,
            confirmationCode: input.newConfirmationCode,
            requestHash,
            externalUserHash: userHash,
            status: affected.length === 0 ? 'completed' : 'in_progress',
            pendingBusinesses: affected.length,
            completedAt: affected.length === 0 ? new Date() : null,
            forwards: { create: (input.spokes ?? []).map((spoke) => ({ spoke })) },
          },
          select: { id: true, confirmationCode: true, status: true },
        });
        return {
          deletionId: row.id,
          confirmationCode: row.confirmationCode,
          status: row.status,
          created: true,
          affected,
        };
      } catch (error) {
        // The same request at the same moment: the other one recorded it and queues the work.
        const raced = await prisma.metaDataDeletion.findUnique({
          where: { requestHash },
          select: { id: true, confirmationCode: true, status: true },
        });
        if (raced === null) throw error;
        return {
          deletionId: raced.id,
          confirmationCode: raced.confirmationCode,
          status: raced.status,
          created: false,
          affected: [],
        };
      }
    },

    async findByCode(confirmationCode) {
      const row = await prisma.metaDataDeletion.findUnique({
        where: { confirmationCode },
        select: {
          status: true,
          createdAt: true,
          completedAt: true,
          forwards: { select: { status: true, doneAt: true } },
        },
      });
      if (row === null) return null;
      const { status, createdAt: receivedAt, completedAt, forwards } = row;
      if (forwards.some((forward) => forward.status !== 'done')) {
        // One that failed too: it is not done, and the page names who to write to.
        return { status: 'in_progress', receivedAt, completedAt: null };
      }
      const times = [completedAt, ...forwards.map(({ doneAt }) => doneAt)];
      const last = Math.max(...times.map((time) => time?.getTime() ?? 0));
      return {
        status,
        receivedAt,
        completedAt: status === 'completed' && last > 0 ? new Date(last) : completedAt,
      };
    },

    async markBusinessDone(deletionId, now) {
      await prisma.$transaction(async (tx) => {
        await tx.metaDataDeletion.updateMany({
          where: { id: deletionId, pendingBusinesses: { gt: 0 } },
          data: { pendingBusinesses: { decrement: 1 } },
        });
        await tx.metaDataDeletion.updateMany({
          where: { id: deletionId, pendingBusinesses: 0, status: { not: 'completed' } },
          data: { status: 'completed', completedAt: now },
        });
      });
    },
  };
}
