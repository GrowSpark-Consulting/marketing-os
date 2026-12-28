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
 * What it writes across businesses (day 23): those jobs, as outbox rows, in the same transaction as the request
 * itself. Either everything Meta asked for is stored or nothing is: a failure answers Meta with a 5xx, and
 * Meta's next try starts from the beginning instead of finding a request nobody works on.
 *
 * `meta_data_deletions` is global (docs/global-tables.md) and holds no personal data: Meta's user ID
 * only as a SHA-256 hash.
 */
import { createHash } from 'node:crypto';
import { databaseClientOf, type Database } from './database.js';
import type { Prisma } from './generated/prisma/client.js';
import type { MetaDataDeletionKind, MetaDataDeletionStatus } from './generated/prisma/enums.js';

export interface AffectedConnection {
  businessId: string;
  connectionId: string;
}

export interface RecordedDeletion {
  deletionId: string;
  confirmationCode: string;
  status: MetaDataDeletionStatus;
  /** False when the same request arrived before: its jobs were queued then. */
  created: boolean;
  /** How many businesses got a job. 0 for a repeat. */
  businesses: number;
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

/** An outbox row, as packages/queue builds it. */
export type RemovalJobRow = Pick<
  Prisma.OutboxEventCreateManyInput,
  'businessId' | 'queue' | 'jobName' | 'jobId' | 'payload' | 'correlationId'
>;

export type RecordDeletionInput = {
  kind: MetaDataDeletionKind;
  /** Day 22, on a forwarder hub: the other deployments, which are told in the same transaction. */
  spokes?: readonly string[];
  /** A new confirmation code (DATA_DELETION_CODE_PATTERN), used only if the request is new. */
  newConfirmationCode: string;
  /** The outbox row of the job that disconnects this business (packages/queue, `outboxRow`). */
  jobFor(deletionId: string, connection: AffectedConnection): RemovalJobRow;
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
  /**
   * Records the request once (same kind + user + issued_at → same row and code), with the jobs that carry it out
   * and, on a hub, what the other deployments are told: all of it or, when this throws, none.
   */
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

  async function connectionsOf(
    tx: Prisma.TransactionClient,
    externalUserId: string,
  ): Promise<AffectedConnection[]> {
    if (!META_ID.test(externalUserId)) return [];
    const rows = await tx.connectedAccount.findMany({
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
  async function connectionsOfHash(
    tx: Prisma.TransactionClient,
    userHash: string,
  ): Promise<AffectedConnection[]> {
    const rows = await tx.$queryRaw<{ business_id: string; id: string }[]>`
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
      const known = async (): Promise<RecordedDeletion | null> => {
        const row = await prisma.metaDataDeletion.findUnique({
          where: { requestHash },
          select: { id: true, confirmationCode: true, status: true },
        });
        if (row === null) return null;
        const { id: deletionId, ...rest } = row;
        return { deletionId, ...rest, created: false, businesses: 0 };
      };
      const before = await known();
      if (before !== null) return before;
      try {
        return await prisma.$transaction(async (tx) => {
          const affected = direct
            ? await connectionsOf(tx, input.externalUserId)
            : await connectionsOfHash(tx, userHash);
          const row = await tx.metaDataDeletion.create({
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
          const jobs = affected.map((connection) => {
            const job = input.jobFor(row.id, connection);
            if (job.businessId !== connection.businessId) {
              throw new Error('A removal job must name the business of its connection.');
            }
            return job;
          });
          if (jobs.length > 0) await tx.outboxEvent.createMany({ data: jobs });
          return {
            deletionId: row.id,
            confirmationCode: row.confirmationCode,
            status: row.status,
            created: true,
            businesses: affected.length,
          };
        });
      } catch (error) {
        // The same request at the same moment: the other one stored it, with its jobs.
        const raced = await known();
        if (raced === null) throw error;
        return raced;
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
