/**
 * The forwarder store (day 22; D23 "Forwarder"): one Meta app serves several deployments. As the other Meta
 * stores it is a narrow subpath, `@marketing-os/db/meta-forwarder`, for apps/api and apps/worker only.
 *
 * Its three tables are global (docs/global-tables.md) and hold IDs and delivery status only: never a lead's
 * answers, a name, a phone, an email, or Meta's user ID in clear.
 *
 * Across businesses it reads one thing: which Pages send their leads to this deployment (the Page's Meta ID of
 * `subscribed` Pages), because one Page may be linked on one deployment only.
 */
import { databaseClientOf, type Database } from './database.js';
import type { Prisma } from './generated/prisma/client.js';
import type { MetaDataDeletionKind } from './generated/prisma/enums.js';

/** A lead as Meta announces it: IDs only. */
export interface ForwardedLead {
  leadId: string;
  pageId: string;
  formId: string | null;
  adId: string | null;
  /** Seconds, as Meta says it. */
  createdTime: number | null;
}
/** An app removal or a data deletion: Meta's user ID and the request as hashes. */
export interface ForwardedRemoval {
  kind: MetaDataDeletionKind;
  requestHash: string;
  userHash: string;
}
export interface ForwarderDelivery {
  id: string;
  spoke: string;
  attempts: number;
  event: { type: 'lead'; lead: ForwardedLead } | { type: 'removal'; removal: ForwardedRemoval };
}
export interface FailedDelivery {
  id: string;
  spoke: string;
  kind: 'lead' | MetaDataDeletionKind;
  attempts: number;
  lastError: string | null;
  createdAt: Date;
}

export interface MetaForwarderStore {
  /** Takes a signature's nonce; false: it was used before. */
  useNonce(nonce: string, expiresAt: Date, now: Date): Promise<boolean>;

  // The hub: which spoke has which Page.
  spokeOfPage(pageId: string): Promise<string | null>;
  /** `taken`: another spoke has the Page, or a business on the hub itself. */
  claimPage(pageId: string, spoke: string, now: Date): Promise<'claimed' | 'taken'>;
  releasePages(pageIds: readonly string[], spoke: string): Promise<void>;
  /** The Pages of deployments that are no longer on the hub's list are free again. */
  releaseOtherSpokes(spokes: readonly string[]): Promise<number>;
  /** Makes the hub's list what the spoke says it has. Claims made after `claimedBefore` are left alone. */
  syncPages(
    pageIds: readonly string[],
    spoke: string,
    claimedBefore: Date,
    now: Date,
  ): Promise<{ conflicts: string[] }>;

  // The hub: what is on its way.
  addLeads(leads: readonly { spoke: string; lead: ForwardedLead }[]): Promise<number>;
  /** What is due for this spoke; nobody else gets it before `leaseUntil`. */
  claimDue(spoke: string, now: Date, leaseUntil: Date, limit: number): Promise<ForwarderDelivery[]>;
  markDone(id: string, now: Date): Promise<void>;
  /** Tried, or not tried because the spoke does not answer (`error` null: it did, and is still at it). */
  tryAgain(id: string, at: Date, error: string | null, tried: boolean): Promise<void>;
  /** Gives up on what is older than this; returns how many. */
  giveUp(leadsBefore: Date, removalsBefore: Date): Promise<number>;
  deleteOld(doneBefore: Date, failedBefore: Date): Promise<number>;
  listFailed(limit: number): Promise<FailedDelivery[]>;
  /** Puts the failed ones back in line. */
  retryFailed(now: Date): Promise<number>;

  // A spoke: what it tells the hub.
  subscribedPages(): Promise<string[]>;
}

/** Meta's IDs are digits; anything else matches nothing. */
const META_ID = /^\d{1,32}$/;
const MAX_ERROR = 100;

/** The same lock as claimLeadPage (meta-webhooks.ts): one claim per Page at a time. */
export const lockLeadPage = (tx: Prisma.TransactionClient, pageId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`meta-lead-page:${pageId}`}, 0))`;

export function createMetaForwarderStore(database: Database): MetaForwarderStore {
  const prisma = databaseClientOf(database);

  const claimPage: MetaForwarderStore['claimPage'] = async (pageId, spoke, now) => {
    if (!META_ID.test(pageId)) return 'taken';
    return prisma.$transaction(async (tx) => {
      await lockLeadPage(tx, pageId);
      const known = await tx.forwarderPage.findUnique({ where: { pageId } });
      if (known !== null && known.spoke !== spoke) return 'taken';
      const here = await tx.connectedAsset.findFirst({
        where: { kind: 'page', externalId: pageId, leadWebhookStatus: 'subscribed' },
        select: { id: true },
      });
      if (here !== null) return 'taken';
      await tx.forwarderPage.upsert({
        where: { pageId },
        create: { pageId, spoke, claimedAt: now },
        update: { claimedAt: now },
      });
      return 'claimed';
    });
  };

  return {
    async useNonce(nonce, expiresAt, now) {
      await prisma.forwarderNonce.deleteMany({ where: { expiresAt: { lt: now } } });
      const { count } = await prisma.forwarderNonce.createMany({
        data: [{ nonce, expiresAt }],
        skipDuplicates: true,
      });
      return count === 1;
    },

    async spokeOfPage(pageId) {
      if (!META_ID.test(pageId)) return null;
      return (await prisma.forwarderPage.findUnique({ where: { pageId } }))?.spoke ?? null;
    },
    claimPage,
    async releasePages(pageIds, spoke) {
      await prisma.forwarderPage.deleteMany({ where: { spoke, pageId: { in: [...pageIds] } } });
    },
    async releaseOtherSpokes(spokes) {
      const { count } = await prisma.forwarderPage.deleteMany({
        where: { spoke: { notIn: [...spokes] } },
      });
      return count;
    },
    async syncPages(pageIds, spoke, claimedBefore, now) {
      await prisma.forwarderPage.deleteMany({
        where: { spoke, pageId: { notIn: [...pageIds] }, claimedAt: { lt: claimedBefore } },
      });
      const known = await prisma.forwarderPage.findMany({
        where: { spoke, pageId: { in: [...pageIds] } },
        select: { pageId: true },
      });
      const have = new Set(known.map((row) => row.pageId));
      const conflicts: string[] = [];
      for (const pageId of pageIds) {
        if (!have.has(pageId) && (await claimPage(pageId, spoke, now)) === 'taken') {
          conflicts.push(pageId);
        }
      }
      return { conflicts };
    },

    async addLeads(leads) {
      if (leads.length === 0) return 0;
      const { count } = await prisma.forwarderDelivery.createMany({
        data: leads.map(({ spoke, lead }) => ({
          spoke,
          metaLeadId: lead.leadId,
          metaPageId: lead.pageId,
          metaFormId: lead.formId,
          metaAdId: lead.adId,
          leadCreatedTime: lead.createdTime,
        })),
        skipDuplicates: true,
      });
      return count;
    },

    async claimDue(spoke, now, leaseUntil, limit) {
      const claimed = await prisma.$queryRaw<{ id: string }[]>`
        UPDATE forwarder_deliveries SET next_attempt_at = ${leaseUntil}, updated_at = ${now}
        WHERE id IN (
          SELECT id FROM forwarder_deliveries
          WHERE spoke = ${spoke} AND status = 'pending' AND next_attempt_at <= ${now}
          ORDER BY next_attempt_at, id LIMIT ${limit} FOR UPDATE SKIP LOCKED
        ) RETURNING id`;
      if (claimed.length === 0) return [];
      const rows = await prisma.forwarderDelivery.findMany({
        where: { id: { in: claimed.map(({ id }) => id) } },
        include: { deletion: true },
        orderBy: { id: 'asc' },
      });
      return rows.flatMap((row): ForwarderDelivery[] => {
        const { id, attempts, deletion, metaLeadId, metaPageId } = row;
        const base = { id, spoke: row.spoke, attempts };
        if (deletion !== null) {
          const { kind, requestHash, externalUserHash: userHash } = deletion;
          return [
            { ...base, event: { type: 'removal', removal: { kind, requestHash, userHash } } },
          ];
        }
        if (metaLeadId === null || metaPageId === null) return [];
        const lead = {
          leadId: metaLeadId,
          pageId: metaPageId,
          formId: row.metaFormId,
          adId: row.metaAdId,
          createdTime: row.leadCreatedTime,
        };
        return [{ ...base, event: { type: 'lead', lead } }];
      });
    },

    async markDone(id, now) {
      await prisma.forwarderDelivery.updateMany({
        where: { id, status: 'pending' },
        data: { status: 'done', doneAt: now, lastError: null, attempts: { increment: 1 } },
      });
    },
    async tryAgain(id, at, error, tried) {
      await prisma.forwarderDelivery.updateMany({
        where: { id, status: 'pending' },
        data: {
          nextAttemptAt: at,
          lastError: error?.slice(0, MAX_ERROR) ?? null,
          ...(tried ? { attempts: { increment: 1 } } : {}),
        },
      });
    },
    async giveUp(leadsBefore, removalsBefore) {
      const { count } = await prisma.forwarderDelivery.updateMany({
        where: {
          status: 'pending',
          OR: [
            { deletionId: null, createdAt: { lt: leadsBefore } },
            { deletionId: { not: null }, createdAt: { lt: removalsBefore } },
          ],
        },
        data: { status: 'failed' },
      });
      return count;
    },
    async deleteOld(doneBefore, failedBefore) {
      // Removals stay: the public status page of the request reads them.
      const { count } = await prisma.forwarderDelivery.deleteMany({
        where: {
          deletionId: null,
          OR: [
            { status: 'done', doneAt: { lt: doneBefore } },
            { status: 'failed', createdAt: { lt: failedBefore } },
          ],
        },
      });
      return count;
    },
    async listFailed(limit) {
      const rows = await prisma.forwarderDelivery.findMany({
        where: { status: 'failed' },
        include: { deletion: { select: { kind: true } } },
        orderBy: { id: 'desc' },
        take: limit,
      });
      return rows.map(({ id, spoke, attempts, lastError, createdAt, deletion }) => ({
        id,
        spoke,
        kind: deletion?.kind ?? 'lead',
        attempts,
        lastError,
        createdAt,
      }));
    },
    async retryFailed(now) {
      // `createdAt` too: it is what "given up" is counted from.
      const { count } = await prisma.forwarderDelivery.updateMany({
        where: { status: 'failed' },
        data: { status: 'pending', nextAttemptAt: now, createdAt: now, attempts: 0 },
      });
      return count;
    },

    async subscribedPages() {
      const rows = await prisma.connectedAsset.findMany({
        where: { kind: 'page', leadWebhookStatus: 'subscribed', business: { deletedAt: null } },
        select: { externalId: true },
        distinct: ['externalId'],
      });
      return rows.map((row) => row.externalId).sort();
    },
  };
}
