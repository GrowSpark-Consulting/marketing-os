/**
 * Raw SQL on business tables (CLAUDE.md rule 3; Week 1 plan day 2). INTERNAL to packages/db: it is
 * not exported from the package, and the tenant client rejects $queryRaw / $executeRaw.
 *
 * Use it only where Prisma's query API cannot express the query (for example pgvector similarity
 * search, week 2). Two checks make a missing business filter fail loudly instead of leaking:
 *
 * 1. The query must bind the business ID as a parameter (`WHERE t.business_id = ${businessId}::uuid`).
 * 2. Every returned row must have a `business_id` column equal to the business ID. Select it, also
 *    in aggregates (`SELECT business_id, count(*) … GROUP BY business_id`).
 */
import { type PrismaClient } from './client.js';
import type { Prisma } from './generated/prisma/client.js';
import { normaliseBusinessId, TenantIsolationError } from './tenant.js';

/** The raw client or an interactive transaction client. */
export type RawQueryable = Pick<PrismaClient, '$queryRaw'>;

export interface BusinessRow {
  business_id: string;
}

export async function queryRawForBusiness<T extends BusinessRow>(
  client: RawQueryable,
  businessId: string,
  sql: Prisma.Sql,
): Promise<T[]> {
  const id = normaliseBusinessId(businessId);
  const bindsBusiness = sql.values.some(
    (value) => typeof value === 'string' && value.toLowerCase() === id,
  );
  if (!bindsBusiness) {
    throw new TenantIsolationError(
      'raw SQL must filter by the business ID bound as a parameter (business_id = ${businessId}::uuid).',
    );
  }

  const rows = await client.$queryRaw<T[]>(sql);
  for (const row of rows) {
    const rowBusiness: unknown = (row as Partial<BusinessRow>).business_id;
    if (typeof rowBusiness !== 'string' || rowBusiness.toLowerCase() !== id) {
      throw new TenantIsolationError(
        'raw SQL returned a row without business_id or from another business.',
      );
    }
  }
  return rows;
}
