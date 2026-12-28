/**
 * The Meta lead-webhook store (Week 3 plan day 16; D23 "Day 16 results"). Meta's lead webhook names
 * a Facebook Page, not a business, so finding the business is a read across businesses. Like the
 * Meta callback store (day 13) it is a narrow subpath, `@marketing-os/db/meta-webhooks`, which ESLint
 * and the import guard allow in apps/api and apps/worker only (approved exception, CLAUDE.md rule 8,
 * D14). It is the ONE place that turns a Page ID into a business, so a future forwarder (a shared
 * Meta app routing each lead to the right deployment) only needs to sit in front of the webhook.
 *
 * What it touches across businesses: `business_id` of Page rows in `connected_assets` (kind, Meta
 * ID and lead-webhook status), nothing else. Everything about the lead is then done by a job in that
 * business's context (tenant client).
 *
 * One Page sends its leads to ONE business per deployment (leads are personal data). A unique index
 * on the Page ID alone would break rule 2 (business_id first in every index), so the claim takes a
 * transaction-scoped advisory lock on the Page ID: two businesses claiming the same Page at the same
 * moment run one after the other, and the second sees the first.
 */
import { databaseClientOf, type Database } from './database.js';
import { lockLeadPage } from './meta-forwarder.js';
import { normaliseBusinessId } from './tenant.js';

/** Meta's IDs are digits; anything else matches nothing. */
const META_ID = /^\d{1,32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where a Page's leads go on this deployment. */
export type LeadPageRoute =
  | { kind: 'business'; businessId: string }
  /** No business receives this Page's leads (unknown, unsubscribed, or its connection is not usable). */
  | { kind: 'unknown' }
  /** More than one business: never deliver (cannot happen while claims go through claimLeadPage). */
  | { kind: 'ambiguous' };

export type LeadPageClaim =
  /** This business's Page row is now `subscribed`. */
  | 'claimed'
  /** Another business already receives this Page's leads. Nothing changed. */
  | 'taken'
  /** Day 22, on a forwarder hub: another deployment receives this Page's leads. Nothing changed. */
  | 'taken_elsewhere'
  /** No such Page row in this business. */
  | 'missing';

export interface ClaimLeadPageInput {
  businessId: string;
  /** Our connected_assets ID of the Page, in that business. */
  assetId: string;
  /** The Page's Meta ID. */
  pageId: string;
  now: Date;
}

export interface MetaWebhookStore {
  /** The business that receives this Page's leads (subscribed, connection active or expiring). */
  resolveLeadPage(pageId: string): Promise<LeadPageRoute>;
  /** Marks the Page `subscribed` in this business, unless another business has it. */
  claimLeadPage(input: ClaimLeadPageInput): Promise<LeadPageClaim>;
}

/** `forwarderHub` (day 22): a Page linked on another deployment cannot be claimed here. */
export function createMetaWebhookStore(
  database: Database,
  { forwarderHub = false }: { forwarderHub?: boolean } = {},
): MetaWebhookStore {
  const prisma = databaseClientOf(database);
  return {
    async resolveLeadPage(pageId) {
      if (!META_ID.test(pageId)) return { kind: 'unknown' };
      const rows = await prisma.connectedAsset.findMany({
        where: {
          kind: 'page',
          externalId: pageId,
          leadWebhookStatus: 'subscribed',
          connection: { provider: 'meta', status: { in: ['active', 'expiring'] } },
          business: { deletedAt: null },
        },
        select: { businessId: true },
        take: 2,
      });
      const [first] = rows;
      if (first === undefined) return { kind: 'unknown' };
      if (rows.length > 1) return { kind: 'ambiguous' };
      return { kind: 'business', businessId: first.businessId };
    },

    async claimLeadPage(input) {
      const businessId = normaliseBusinessId(input.businessId);
      if (!META_ID.test(input.pageId) || !UUID.test(input.assetId)) return 'missing';
      return prisma.$transaction(async (tx) => {
        // One claim per Page at a time, across every business and process (released at commit).
        await lockLeadPage(tx, input.pageId);
        if (forwarderHub) {
          const { pageId } = input;
          if ((await tx.forwarderPage.count({ where: { pageId } })) > 0) return 'taken_elsewhere';
        }
        const other = await tx.connectedAsset.findFirst({
          where: {
            kind: 'page',
            externalId: input.pageId,
            leadWebhookStatus: 'subscribed',
            businessId: { not: businessId },
          },
          select: { id: true },
        });
        if (other !== null) return 'taken';
        const updated = await tx.connectedAsset.updateMany({
          where: { businessId, id: input.assetId, kind: 'page', externalId: input.pageId },
          data: {
            leadWebhookStatus: 'subscribed',
            leadWebhookFailure: null,
            leadWebhookChangedAt: input.now,
          },
        });
        return updated.count === 1 ? 'claimed' : 'missing';
      });
    },
  };
}
