/**
 * AI usage totals by local day (the usage card, V1 plan 9.8). Grouping by a date in the business's
 * timezone cannot be written with Prisma's query API, so it is raw SQL through queryRawForBusiness
 * (CLAUDE.md rule 3): the business ID is bound and every row carries business_id.
 */
import type { PrismaClient } from './client.js';
import { Prisma } from './generated/prisma/client.js';
import { queryRawForBusiness } from './raw.js';

export interface DailyCredits {
  /** Local date in the given timezone, YYYY-MM-DD. */
  date: string;
  credits: number;
}

export interface AiUsageStore {
  /** Credits per local day for one business in [from, to). Days without usage are absent. */
  creditsByDay(businessId: string, from: Date, to: Date, timeZone: string): Promise<DailyCredits[]>;
}

export function createAiUsageStore(prisma: PrismaClient): AiUsageStore {
  return {
    async creditsByDay(businessId, from, to, timeZone) {
      const rows = await queryRawForBusiness<{ business_id: string; day: string; credits: bigint }>(
        prisma,
        businessId,
        Prisma.sql`
          SELECT business_id,
                 to_char(created_at AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS day,
                 SUM(credits)::bigint AS credits
            FROM ai_usage
           WHERE business_id = ${businessId}::uuid
             AND created_at >= ${from}
             AND created_at < ${to}
           GROUP BY business_id, day
           ORDER BY day`,
      );
      return rows.map((row) => ({ date: row.day, credits: Number(row.credits) }));
    },
  };
}
