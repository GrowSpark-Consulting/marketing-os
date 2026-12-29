/**
 * The counts of the consent audit (D37). Months in the business's timezone cannot be written with Prisma's query API, so
 * this is raw SQL through queryRawForBusiness (CLAUDE.md rule 3). Only contacts that are not deleted or being erased.
 */
import type { PrismaClient } from './client.js';
import { Prisma } from './generated/prisma/client.js';
import { queryRawForBusiness } from './raw.js';

export interface ConsentPeople {
  granted: number;
  withdrawn: number;
  /** Granted, and with an address for the channel: the rule of the gateway's consent.filterEligible. */
  reachable: number;
}

export interface ConsentRecordCount {
  channel: 'whatsapp' | 'email';
  source: 'form' | 'import' | 'ad_lead' | 'manual' | 'whatsapp' | 'email';
  status: 'granted' | 'withdrawn';
  /** YYYY-MM in the given timezone. */
  month: string;
  records: number;
}

export interface ConsentAuditStore {
  people(
    businessId: string,
  ): Promise<{ contacts: number; whatsapp: ConsentPeople; email: ConsentPeople }>;
  /** Oldest month first. */
  records(businessId: string, timeZone: string): Promise<ConsentRecordCount[]>;
}

export function createConsentAuditStore(prisma: PrismaClient): ConsentAuditStore {
  return {
    async people(businessId) {
      const [row] = await queryRawForBusiness<{
        business_id: string;
        contacts: number;
        w_granted: number;
        w_withdrawn: number;
        w_reachable: number;
        e_granted: number;
        e_withdrawn: number;
        e_reachable: number;
      }>(
        prisma,
        businessId,
        Prisma.sql`
          SELECT business_id,
                 count(*)::int AS contacts,
                 (count(*) FILTER (WHERE whatsapp_consent = 'granted'))::int AS w_granted,
                 (count(*) FILTER (WHERE whatsapp_consent = 'withdrawn'))::int AS w_withdrawn,
                 (count(*) FILTER (WHERE whatsapp_consent = 'granted' AND phone IS NOT NULL))::int AS w_reachable,
                 (count(*) FILTER (WHERE email_consent = 'granted'))::int AS e_granted,
                 (count(*) FILTER (WHERE email_consent = 'withdrawn'))::int AS e_withdrawn,
                 (count(*) FILTER (WHERE email_consent = 'granted' AND email IS NOT NULL))::int AS e_reachable
            FROM contacts
           WHERE business_id = ${businessId}::uuid
             AND deleted_at IS NULL
             AND erase_requested_at IS NULL
           GROUP BY business_id`,
      );
      return {
        contacts: row?.contacts ?? 0,
        whatsapp: {
          granted: row?.w_granted ?? 0,
          withdrawn: row?.w_withdrawn ?? 0,
          reachable: row?.w_reachable ?? 0,
        },
        email: {
          granted: row?.e_granted ?? 0,
          withdrawn: row?.e_withdrawn ?? 0,
          reachable: row?.e_reachable ?? 0,
        },
      };
    },

    async records(businessId, timeZone) {
      const rows = await queryRawForBusiness<{ business_id: string } & ConsentRecordCount>(
        prisma,
        businessId,
        Prisma.sql`
          SELECT r.business_id,
                 r.channel::text AS channel,
                 r.source::text AS source,
                 r.status::text AS status,
                 to_char(r.recorded_at AT TIME ZONE ${timeZone}, 'YYYY-MM') AS month,
                 count(*)::int AS records
            FROM contact_consents r
            JOIN contacts c ON c.business_id = r.business_id AND c.id = r.contact_id
           WHERE r.business_id = ${businessId}::uuid
             AND r.channel IN ('whatsapp', 'email')
             AND c.deleted_at IS NULL
             AND c.erase_requested_at IS NULL
           GROUP BY r.business_id, r.channel, r.source, r.status, month
           ORDER BY month, r.channel, r.source, r.status`,
      );
      return rows.map(({ channel, source, status, month, records }) => ({
        channel,
        source,
        status,
        month,
        records,
      }));
    },
  };
}
