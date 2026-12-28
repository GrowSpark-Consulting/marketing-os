/**
 * From the address a visitor sent a form on, back to the campaign and the ad that brought them (Week 4
 * plan, forms; docs/api/week-3-contract-answers.md, day 19).
 *
 * Our ads open a landing page with `utm_campaign=<campaign ID>` and `utm_content=<ad ID>`. The address is
 * the visitor's word: a tag it had before we added ours is kept, another tool may use the same names, and
 * anyone can type an ID. So a tag counts only when it is one of this business's own IDs.
 */
import type { ExecutionContext } from '@marketing-os/core';
import { z } from 'zod';

/** What an address says, not checked yet. */
export interface CampaignTags {
  campaignId: string | null;
  adId: string | null;
}

/** The campaign that brought a visitor. */
export interface CampaignSource {
  campaignId: string;
  /** Null when the address does not say which ad. */
  adId: string | null;
}

/** Longer than any address of ours (`ad_creatives.destination_url`), with room for Facebook's `fbclid`. */
const MAX_URL_LENGTH = 8192;
const idSchema = z.uuidv7();

/** The one ID under this name. Other tools' values are passed over; two different IDs say nothing. */
function onlyId(query: URLSearchParams, name: string): string | null {
  const ids = new Set(
    query
      .getAll(name)
      .map((value) => value.trim().toLowerCase())
      .filter((value) => idSchema.safeParse(value).success),
  );
  const [id] = ids;
  return ids.size === 1 && id !== undefined ? id : null;
}

/** The tags that look like our IDs. Reads the query only, not the fragment, and never fails. */
export function readCampaignTags(pageUrl: string): CampaignTags {
  if (pageUrl.length > MAX_URL_LENGTH || !URL.canParse(pageUrl)) {
    return { campaignId: null, adId: null };
  }
  const { searchParams } = new URL(pageUrl);
  return {
    campaignId: onlyId(searchParams, 'utm_campaign'),
    adId: onlyId(searchParams, 'utm_content'),
  };
}

/**
 * The campaign of the context's business that this address leads back to, or null. An unknown ID and
 * another business's are the same: null, without a hint. Read-only.
 */
export async function findCampaignSource(
  ctx: ExecutionContext,
  pageUrl: string,
): Promise<CampaignSource | null> {
  const tags = readCampaignTags(pageUrl);
  // The address may have a `utm_campaign` of its own; the ad then still knows its campaign.
  const ad =
    tags.adId === null
      ? null
      : await ctx.db.ad.findFirst({
          where: { id: tags.adId },
          select: { id: true, adSet: { select: { campaignId: true } } },
        });
  const campaign =
    tags.campaignId === null
      ? null
      : await ctx.db.campaign.findFirst({ where: { id: tags.campaignId }, select: { id: true } });
  if (ad === null) return campaign === null ? null : { campaignId: campaign.id, adId: null };
  // Both ours, but the ad is of another campaign: one of them was in the address before. We cannot tell
  // which, and a wrong campaign is worse than none.
  if (campaign !== null && campaign.id !== ad.adSet.campaignId) return null;
  return { campaignId: ad.adSet.campaignId, adId: ad.id };
}
