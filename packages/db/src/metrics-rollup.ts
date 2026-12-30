/**
 * The daily numbers of leads and customers (`business_metrics_daily`, module `contacts`; D45), worked out from touches,
 * status changes and customers. Raw SQL: days in the business's timezone cannot be grouped with Prisma's query API.
 *
 * Triggers note every day that a change makes out of date in `metrics_refresh_marks`, in the transaction of the change. A
 * refresh takes the marks away and works those days out again, whole: running it twice gives the same rows.
 *
 * | Metric | A row for each | Its day |
 * | --- | --- | --- |
 * | `leads` | touch that is not an import | when it happened |
 * | `contacted_last`, `contacted_first` | change from New to Contacted or Customer of someone who enquired | the change |
 * | `customers_last`, `customers_first` | customer, except those that were customers already when they were imported | became one |
 * | `revenue_last`, `revenue_first` | the value of those customers, per currency | became one |
 *
 * `_last` and `_first`: whether the last or the first touch gets the credit. They are the same people twice: never add them.
 * Contacts that are deleted or being erased do not count.
 */
import type { PrismaClient } from './client.js';
import { Prisma } from './generated/prisma/client.js';
import { queryRawForBusiness } from './raw.js';

export interface MetricsRollupStore {
  /**
   * Works out what changed since the last time. `lastDays`: these last days too, changed or not. Returns how many days were
   * worked out, or `all`.
   */
  refresh(businessId: string, options?: { lastDays?: number; now?: Date }): Promise<number | 'all'>;
}

const { sql, empty } = Prisma;

export function createMetricsRollupStore(prisma: PrismaClient): MetricsRollupStore {
  return {
    async refresh(businessId, { lastDays = 0, now = new Date() } = {}) {
      if (lastDays === 0) {
        const marked = await queryRawForBusiness(
          prisma,
          businessId,
          sql`SELECT business_id FROM metrics_refresh_marks WHERE business_id = ${businessId}::uuid LIMIT 1`,
        );
        if (marked.length === 0) return 0;
      }
      return prisma.$transaction(
        async (tx) => {
          // One at a time per business. Whoever waits here finds the marks gone, and the numbers there.
          await queryRawForBusiness(
            tx,
            businessId,
            sql`SELECT ${businessId}::uuid AS business_id,
                       pg_advisory_xact_lock(hashtextextended('metrics:' || ${businessId}, 0))::text AS locked`,
          );
          // Later statements see at least what this one sees, so a change whose mark goes here is counted below.
          const gone = await queryRawForBusiness<{ business_id: string; day: string | null }>(
            tx,
            businessId,
            sql`WITH gone AS (
                  DELETE FROM metrics_refresh_marks WHERE business_id = ${businessId}::uuid
                  RETURNING business_id, date
                )
                SELECT DISTINCT business_id, date::text AS day FROM gone
                UNION
                SELECT id AS business_id, ((${now}::timestamptz AT TIME ZONE timezone)::date - n)::text AS day
                  FROM businesses, generate_series(0, ${lastDays}::int - 1) n
                 WHERE id = ${businessId}::uuid`,
          );
          if (gone.length === 0) return 0;
          const all = gone.some(({ day }) => day === null);
          const days = gone.flatMap(({ day }) => day ?? []);
          await queryRawForBusiness(
            tx,
            businessId,
            sql`WITH old AS (
                  DELETE FROM business_metrics_daily
                   WHERE business_id = ${businessId}::uuid AND module = 'contacts'
                     ${all ? empty : sql`AND date = ANY(${days}::date[])`}
                  RETURNING business_id
                )
                SELECT business_id, count(*)::int AS days FROM old GROUP BY business_id`,
          );
          await queryRawForBusiness(tx, businessId, numbers(businessId, all ? null : days));
          return all ? 'all' : days.length;
        },
        // The first time, a large business has years to work out.
        { isolationLevel: 'ReadCommitted', maxWait: 10_000, timeout: 60_000 },
      );
    },
  };
}

/** Works out these days (null: all) and writes them. */
function numbers(businessId: string, days: readonly string[] | null): Prisma.Sql {
  const dayOf = (at: Prisma.Sql) => sql`(${at} AT TIME ZONE b.timezone)::date`;
  /** The range is what an index can use; the list is what is asked. */
  const within = (at: Prisma.Sql) => {
    if (days === null) return empty;
    const sorted = [...days].sort();
    return sql`
      AND ${at} >= (${sorted[0]}::date)::timestamp AT TIME ZONE b.timezone
      AND ${at} < (${sorted.at(-1)}::date + 1)::timestamp AT TIME ZONE b.timezone
      AND ${dayOf(at)} = ANY(${sorted}::date[])`;
  };
  const counted = sql`c.deleted_at IS NULL AND c.erase_requested_at IS NULL`;
  const contacted = (metric: string, order: Prisma.Sql) => sql`
    SELECT ${dayOf(sql`e.occurred_at`)}, ${metric}, t.source::text, t.campaign_id, NULL::text, 1::bigint
      FROM b
      JOIN contact_events e ON e.business_id = b.id AND e.type = 'lead_status.changed'
      JOIN contacts c ON c.business_id = e.business_id AND c.id = e.contact_id
      JOIN LATERAL (
        SELECT source, campaign_id FROM contact_touches
         WHERE business_id = e.business_id AND contact_id = e.contact_id
           AND source <> 'import' AND occurred_at <= e.occurred_at
         ORDER BY occurred_at ${order}, id ${order} LIMIT 1
      ) t ON true
     WHERE e.data ->> 'from' = 'new' AND e.data ->> 'to' IN ('contacted', 'customer')
       AND ${counted} ${within(sql`e.occurred_at`)}`;
  const won = (metric: string, touch: Prisma.Sql, value: Prisma.Sql, more: Prisma.Sql) => sql`
    SELECT ${dayOf(sql`c.customer_since`)}, ${metric}, t.source::text, t.campaign_id, ${value}
      FROM b
      JOIN contacts c ON c.business_id = b.id AND c.lead_status = 'customer' AND c.customer_since IS NOT NULL
      LEFT JOIN contact_touches t ON t.business_id = c.business_id AND t.id = ${touch}
     WHERE ${counted} ${more} ${within(sql`c.customer_since`)}
       AND NOT (c.source = 'import' AND NOT EXISTS (
         SELECT 1 FROM contact_events e
          WHERE e.business_id = c.business_id AND e.contact_id = c.id
            AND e.type = 'lead_status.changed' AND e.data ->> 'to' = 'customer'))`;
  const one = sql`NULL::text, 1::bigint`;
  const value = sql`c.customer_value_currency::text, c.customer_value_minor`;
  const hasValue = sql`AND c.customer_value_minor > 0 AND c.customer_value_currency IS NOT NULL`;
  const [last, first] = [sql`c.customer_last_touch_id`, sql`c.customer_first_touch_id`];

  return sql`
    WITH b AS (SELECT id, timezone FROM businesses WHERE id = ${businessId}::uuid),
    facts (day, metric, source, campaign_id, currency, value) AS (
      SELECT ${dayOf(sql`t.occurred_at`)}, 'leads', t.source::text, t.campaign_id, NULL::text, 1::bigint
        FROM b
        JOIN contact_touches t ON t.business_id = b.id AND t.source <> 'import'
        JOIN contacts c ON c.business_id = t.business_id AND c.id = t.contact_id
       WHERE ${counted} ${within(sql`t.occurred_at`)}
      UNION ALL ${contacted('contacted_last', sql`DESC`)}
      UNION ALL ${contacted('contacted_first', sql`ASC`)}
      UNION ALL ${won('customers_last', last, one, empty)}
      UNION ALL ${won('customers_first', first, one, empty)}
      UNION ALL ${won('revenue_last', last, value, hasValue)}
      UNION ALL ${won('revenue_first', first, value, hasValue)}
    ),
    written AS (
      INSERT INTO business_metrics_daily
        (id, business_id, date, module, metric, source, campaign_id, currency, series, value, as_of)
      SELECT uuid_v7(), b.id, f.day, 'contacts', f.metric, f.source::touch_source, f.campaign_id, f.currency,
             concat_ws('|', f.metric, coalesce(f.source, ''), coalesce(f.campaign_id::text, ''), coalesce(f.currency, '')),
             sum(f.value), now()
        FROM facts f CROSS JOIN b
       GROUP BY b.id, f.day, f.metric, f.source, f.campaign_id, f.currency
      RETURNING business_id
    )
    SELECT business_id, count(*)::int AS rows FROM written GROUP BY business_id`;
}
