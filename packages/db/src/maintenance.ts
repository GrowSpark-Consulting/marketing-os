/**
 * The maintenance store (Week 2 plan day 11; D11, D15, D19): two deliberate deletes that the tenant
 * client refuses on purpose.
 *
 * Published as the subpath `@marketing-os/db/maintenance`, which ESLint and the import guard allow
 * in apps/worker only.
 *
 * - `eraseContact`: "delete my data" for one contact (an Owner-only job). In one transaction, in a
 *   fixed order: tag links, duplicate flags, consent proof and the timeline (both append-only through
 *   the tenant client), its Meta leads with their raw payloads (day 16), its touches (week 5), its instant replies (week 7), the business's idempotency
 *   records whose stored response holds the contact or one of its consent, timeline, duplicate or
 *   lead IDs, then the contact. Only a contact whose erase
 *   was requested (`erase_requested_at`) is removed. Returns counts only, never personal data. Of a Meta lead only
 *   its IDs stay for 30 days (webhook_events), so Meta cannot bring the person back (Week 10).
 * - `deleteExpiredIdempotencyKeys`: the hourly clean-up of stored responses past their 24 hours,
 *   for every business (and the global user-route table). It deletes only expired rows and reads
 *   nothing.
 * - Day 33 (D36): `createBusinessErasureStore` (business-erasure.ts) removes a whole business, after its grace period.
 */
export { createBusinessErasureStore, type BusinessErasureStore } from './business-erasure.js';
export { BUSINESS_TABLES, type BusinessTable } from './business-data/index.js';

import { databaseClientOf, type Database } from './database.js';
import { normaliseBusinessId } from './tenant.js';

/** What an erase removed (no personal data: safe for the activity log). */
export interface ContactErasureCounts {
  tagLinks: number;
  duplicates: number;
  consents: number;
  timelineEvents: number;
  /** Day 16: leads from Meta instant forms (their raw payloads go with them). */
  metaLeads: number;
  /** Day 23: leads from website forms. The website module's own submissions are not here. */
  websiteLeads: number;
  /** Week 5: how the person reached the business (D34). */
  touches: number;
  /** Week 7: instant replies to its leads (D44). */
  leadReplies: number;
  idempotencyRecords: number;
}

export interface ExpiredIdempotencyCounts {
  businessKeys: number;
  userKeys: number;
}

export interface MaintenanceStore {
  /**
   * Permanently removes the contact and everything about it (above). Null when the contact does not
   * exist in this business or its erase was not requested (nothing is removed).
   */
  eraseContact(businessId: string, contactId: string): Promise<ContactErasureCounts | null>;
  /** Deletes every idempotency record (business and user routes) that expired at or before `now`. */
  deleteExpiredIdempotencyKeys(now: Date): Promise<ExpiredIdempotencyCounts>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** LIKE patterns for IDs (UUIDs hold no LIKE wildcards, checked anyway). */
function idPatterns(ids: readonly string[]): string[] {
  return ids.filter((id) => UUID.test(id)).map((id) => `%${id.toLowerCase()}%`);
}

export function createMaintenanceStore(database: Database): MaintenanceStore {
  const prisma = databaseClientOf(database);
  return {
    async eraseContact(rawBusinessId, contactId) {
      const businessId = normaliseBusinessId(rawBusinessId);
      if (!UUID.test(contactId)) return null;
      return prisma.$transaction(async (tx) => {
        const contact = await tx.contact.findFirst({
          where: { businessId, id: contactId, eraseRequestedAt: { not: null } },
          select: { id: true },
        });
        if (contact === null) return null;
        const owned = { businessId, contactId };

        // IDs that responses about this contact carry, collected before the rows go.
        const [consentIds, eventIds, duplicateIds, leadIds, websiteLeadIds, touchIds] =
          await Promise.all([
            tx.contactConsent.findMany({ where: owned, select: { id: true } }),
            tx.contactEvent.findMany({ where: owned, select: { id: true } }),
            tx.contactDuplicate.findMany({
              where: { businessId, OR: [{ contactAId: contactId }, { contactBId: contactId }] },
              select: { id: true },
            }),
            tx.metaLead.findMany({
              where: owned,
              select: { id: true, metaLeadId: true, metaPageId: true },
            }),
            tx.websiteLead.findMany({ where: owned, select: { id: true } }),
            tx.contactTouch.findMany({ where: owned, select: { id: true } }),
          ]);

        const tagLinks = await tx.contactTagLink.deleteMany({ where: owned });
        const duplicates = await tx.contactDuplicate.deleteMany({
          where: { businessId, OR: [{ contactAId: contactId }, { contactBId: contactId }] },
        });
        const consents = await tx.contactConsent.deleteMany({ where: owned });
        const events = await tx.contactEvent.deleteMany({ where: owned });
        // The lead's raw payload goes with it (ON DELETE CASCADE from its lead).
        const leads = await tx.metaLead.deleteMany({ where: owned });
        // Meta still has the lead: without a trace of it, a repeated webhook or the 15-minute safety net would bring
        // the person back. So its event stays (or is written) as processed, with IDs only, for the 30 days Meta's
        // leads can be read; the clean-up of webhook events then removes it. The key is packages/gateway's.
        const erasedAt = new Date();
        for (const lead of leadIds) {
          const eventKey = `leadgen:${lead.metaPageId}:${lead.metaLeadId}`;
          const marker = {
            status: 'processed' as const,
            payload: {},
            error: null,
            receivedAt: erasedAt,
            processedAt: erasedAt,
          };
          await tx.webhookEvent.upsert({
            where: {
              businessId_platform_eventKey: { businessId, platform: 'meta', eventKey },
            },
            create: { businessId, platform: 'meta', eventKey, topic: 'leadgen', ...marker },
            update: marker,
          });
        }
        const websiteLeads = await tx.websiteLead.deleteMany({ where: owned });
        const leadReplies = await tx.leadReply.deleteMany({ where: owned });
        // The contact points at its touches: let go of them first.
        await tx.contact.update({
          where: { id: contactId, businessId },
          data: {
            firstTouchId: null,
            lastTouchId: null,
            customerFirstTouchId: null,
            customerLastTouchId: null,
          },
        });
        const touches = await tx.contactTouch.deleteMany({ where: owned });

        // A replayable response (D15, up to 24 hours) may hold the contact's details: remove every
        // stored response of this business that mentions one of its IDs.
        const patterns = idPatterns([
          contactId,
          ...consentIds.map((row) => row.id),
          ...eventIds.map((row) => row.id),
          ...duplicateIds.map((row) => row.id),
          ...leadIds.map((row) => row.id),
          ...websiteLeadIds.map((row) => row.id),
          ...touchIds.map((row) => row.id),
        ]);
        const idempotencyRecords = await tx.$executeRaw`
          DELETE FROM "idempotency_keys"
           WHERE "business_id" = ${businessId}::uuid
             AND "response_body" IS NOT NULL
             AND "response_body"::text LIKE ANY (${patterns}::text[])`;

        await tx.contact.delete({ where: { id: contactId, businessId } });
        return {
          tagLinks: tagLinks.count,
          duplicates: duplicates.count,
          consents: consents.count,
          timelineEvents: events.count,
          metaLeads: leads.count,
          websiteLeads: websiteLeads.count,
          touches: touches.count,
          leadReplies: leadReplies.count,
          idempotencyRecords,
        };
      });
    },

    async deleteExpiredIdempotencyKeys(now) {
      const [businessKeys, userKeys] = await prisma.$transaction([
        prisma.idempotencyKey.deleteMany({ where: { expiresAt: { lte: now } } }),
        prisma.userIdempotencyKey.deleteMany({ where: { expiresAt: { lte: now } } }),
      ]);
      return { businessKeys: businessKeys.count, userKeys: userKeys.count };
    },
  };
}
