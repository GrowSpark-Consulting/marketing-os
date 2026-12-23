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

export interface RecordDeletionInput {
  kind: MetaDataDeletionKind;
  /** Meta's app-scoped user ID from the verified signed_request. Hashed before it is stored. */
  externalUserId: string;
  /** The signed_request's `issued_at` (seconds), part of "the same request". */
  issuedAt: number;
  /** A new confirmation code (DATA_DELETION_CODE_PATTERN), used only if the request is new. */
  newConfirmationCode: string;
}

export interface MetaCallbackStore {
  /** Records the request once (same kind + user + issued_at → same row and code). */
  recordRequest(input: RecordDeletionInput): Promise<RecordedDeletion>;
  /** The public status page. Null for an unknown code. */
  findByCode(confirmationCode: string): Promise<DeletionStatus | null>;
  /** One affected business is done; the request is `completed` when none is left. */
  markBusinessDone(deletionId: string, now: Date): Promise<void>;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Meta's IDs are digits; anything else matches nothing. */
const META_ID = /^\d{1,32}$/;

export function createMetaCallbackStore(database: Database): MetaCallbackStore {
  const prisma = databaseClientOf(database);
  return {
    async recordRequest(input) {
      const requestHash = sha256(`${input.kind}:${input.externalUserId}:${String(input.issuedAt)}`);
      const existing = await prisma.metaDataDeletion.findUnique({
        where: { requestHash },
        select: { id: true, confirmationCode: true },
      });
      if (existing !== null) {
        return {
          deletionId: existing.id,
          confirmationCode: existing.confirmationCode,
          created: false,
          affected: [],
        };
      }
      const affected = META_ID.test(input.externalUserId)
        ? (
            await prisma.connectedAccount.findMany({
              where: {
                provider: 'meta',
                status: { not: 'disconnected' },
                externalUserIds: { has: input.externalUserId },
              },
              select: { businessId: true, id: true },
              orderBy: { id: 'asc' },
            })
          ).map((row) => ({ businessId: row.businessId, connectionId: row.id }))
        : [];
      try {
        const row = await prisma.metaDataDeletion.create({
          data: {
            kind: input.kind,
            confirmationCode: input.newConfirmationCode,
            requestHash,
            externalUserHash: sha256(input.externalUserId),
            status: affected.length === 0 ? 'completed' : 'in_progress',
            pendingBusinesses: affected.length,
            completedAt: affected.length === 0 ? new Date() : null,
          },
          select: { id: true, confirmationCode: true },
        });
        return {
          deletionId: row.id,
          confirmationCode: row.confirmationCode,
          created: true,
          affected,
        };
      } catch (error) {
        // The same request at the same moment: the other one recorded it and queues the work.
        const raced = await prisma.metaDataDeletion.findUnique({
          where: { requestHash },
          select: { id: true, confirmationCode: true },
        });
        if (raced === null) throw error;
        return {
          deletionId: raced.id,
          confirmationCode: raced.confirmationCode,
          created: false,
          affected: [],
        };
      }
    },

    async findByCode(confirmationCode) {
      const row = await prisma.metaDataDeletion.findUnique({
        where: { confirmationCode },
        select: { status: true, createdAt: true, completedAt: true },
      });
      return row === null
        ? null
        : { status: row.status, receivedAt: row.createdAt, completedAt: row.completedAt };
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
