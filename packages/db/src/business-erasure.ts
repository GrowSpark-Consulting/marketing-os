/**
 * Removing a whole business for good (D36; V1 plan 9.6). Published with the maintenance store, for apps/worker only.
 *
 * - Nothing is removed unless the business's deletion was requested, its grace period is over and `claim` said so:
 *   the row is the only authority, never a job's payload.
 * - `eraseRows` goes through BUSINESS_TABLES backwards (children first), a few thousand rows at a time, so it never
 *   holds one long transaction. It may stop anywhere and be run again.
 * - `finish` removes what is left with the business itself and writes the one platform-level record, in one transaction.
 *
 * `listOverdue` is a deliberate cross-business read: the IDs of businesses whose deletion did not go on, for the
 * worker's hourly pass. It returns nothing else.
 */
import { BUSINESS_TABLES, type BusinessTable } from './business-data/index.js';
import type { PrismaClient } from './client.js';
import { databaseClientOf, type Database } from './database.js';
import { Prisma } from './generated/prisma/client.js';
import { normaliseBusinessId } from './tenant.js';

/** Deleted together with the business: a retried job still needs its task, and people are told who asked. */
const KEPT_UNTIL_THE_END = new Set(['memberships', 'scheduled_tasks', 'approvals']);
const DEFAULT_BATCH = 5000;

export interface BusinessErasureStore {
  /**
   * The point of no return: true when the business may be erased now (due, or already being erased). False: unknown,
   * not requested, cancelled or not due.
   */
  claim(businessId: string, now: Date): Promise<boolean>;
  /** Deletes the business's rows; the number removed per table (no names, no personal data). */
  eraseRows(businessId: string, options?: { batchSize?: number }): Promise<Record<string, number>>;
  /** Removes the rest and the business, and records that it was deleted. False: it was not claimed, or is gone. */
  finish(businessId: string, now: Date): Promise<boolean>;
  /**
   * Businesses to push on: `stop`: requested before `requestedBefore` and still connected; `erase`: due before
   * `dueBefore` and still there.
   */
  listOverdue(limits: {
    requestedBefore: Date;
    dueBefore: Date;
  }): Promise<{ stop: string[]; erase: string[] }>;
}

type Executor = Pick<PrismaClient, '$executeRaw'>;
// Only names of checkedTables (types.ts) get here: they are identifiers and cannot be parameters.
const identifier = (name: string) => Prisma.raw(`"${name}"`);

async function letGoOfLaterRows(
  db: Executor,
  { table, laterColumns = [] }: BusinessTable,
  id: string,
) {
  if (laterColumns.length === 0) return;
  const set = Prisma.join(laterColumns.map((column) => Prisma.sql`${identifier(column)} = NULL`));
  const any = Prisma.join(
    laterColumns.map((column) => Prisma.sql`${identifier(column)} IS NOT NULL`),
    ' OR ',
  );
  await db.$executeRaw`
    UPDATE ${identifier(table)} SET ${set} WHERE "business_id" = ${id}::uuid AND (${any})`;
}

export function createBusinessErasureStore(database: Database): BusinessErasureStore {
  const prisma = databaseClientOf(database);
  const childrenFirst = [...BUSINESS_TABLES].reverse();

  async function assertClaimed(db: Pick<PrismaClient, 'business'>, id: string): Promise<boolean> {
    const row = await db.business.findFirst({
      where: { id, eraseStartedAt: { not: null }, deletionDueAt: { not: null } },
      select: { id: true },
    });
    return row !== null;
  }

  return {
    async claim(rawBusinessId, now) {
      const id = normaliseBusinessId(rawBusinessId);
      await prisma.business.updateMany({
        where: { id, deletionDueAt: { lte: now }, eraseStartedAt: null },
        data: { eraseStartedAt: now },
      });
      return assertClaimed(prisma, id);
    },

    async eraseRows(rawBusinessId, { batchSize = DEFAULT_BATCH } = {}) {
      const id = normaliseBusinessId(rawBusinessId);
      if (!(await assertClaimed(prisma, id))) throw new Error('This business is not being erased.');
      const counts: Record<string, number> = {};
      for (const table of childrenFirst) await letGoOfLaterRows(prisma, table, id);
      for (const { table } of childrenFirst) {
        if (KEPT_UNTIL_THE_END.has(table)) continue;
        let total = 0;
        for (;;) {
          const removed = await prisma.$executeRaw`
            DELETE FROM ${identifier(table)} WHERE "business_id" = ${id}::uuid AND "id" IN (
              SELECT "id" FROM ${identifier(table)} WHERE "business_id" = ${id}::uuid LIMIT ${batchSize})`;
          total += removed;
          if (removed < batchSize) break;
        }
        if (total > 0) counts[table] = total;
      }
      return counts;
    },

    async finish(rawBusinessId, now) {
      const id = normaliseBusinessId(rawBusinessId);
      return prisma.$transaction(
        async (tx) => {
          // Locks the row: from here on nothing can add a row that points at the business.
          await tx.$executeRaw`SELECT 1 FROM "businesses" WHERE "id" = ${id}::uuid FOR UPDATE`;
          if (!(await assertClaimed(tx, id))) return false;
          const business = await tx.business.findUniqueOrThrow({
            where: { id },
            select: { deletionRequestedAt: true, deletionRequestedByUserId: true },
          });
          // Everything again: a webhook may have added a row since `eraseRows`.
          for (const table of childrenFirst) await letGoOfLaterRows(tx, table, id);
          for (const { table } of childrenFirst) {
            await tx.$executeRaw`DELETE FROM ${identifier(table)} WHERE "business_id" = ${id}::uuid`;
          }
          await tx.business.delete({ where: { id } });
          await tx.businessDeletion.create({
            data: {
              deletedBusinessId: id,
              requestedByUserId: business.deletionRequestedByUserId,
              requestedAt: business.deletionRequestedAt ?? now,
              deletedAt: now,
            },
          });
          return true;
        },
        { timeout: 120_000 },
      );
    },

    async listOverdue({ requestedBefore, dueBefore }) {
      const rows = await prisma.business.findMany({
        where: {
          OR: [
            { deletionRequestedAt: { lte: requestedBefore }, deletionStoppedAt: null },
            { deletionDueAt: { lte: dueBefore } },
          ],
        },
        select: { id: true, deletionDueAt: true },
        orderBy: { id: 'asc' },
      });
      const due = (row: { deletionDueAt: Date | null }) =>
        row.deletionDueAt !== null && row.deletionDueAt <= dueBefore;
      return {
        stop: rows.filter((row) => !due(row)).map((row) => row.id),
        erase: rows.filter(due).map((row) => row.id),
      };
    },
  };
}
