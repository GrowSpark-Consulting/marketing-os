/**
 * Acquisition touches (V1 plan 3.6; D34; contracts shared/contact-touches.ts): each time a person reaches the
 * business, or is added to it, one row of `contact_touches`, in the same shape for every source. The contact keeps
 * its first and last touch; a customer keeps the two it had when it became one, so later touches never move the
 * credit for a sale.
 *
 * Written only together with the contact: by `findOrCreateContacts` (contact-match.ts), which every source goes
 * through and which cannot be called without a touch, and by the route that adds a contact by hand.
 */
import type { ContactTouch as ContactTouchView, TouchUtm } from '@marketing-os/contracts';
import { touchUtmSchema } from '@marketing-os/contracts';
import type { ContactTouch, TenantTransaction, TouchSource } from '@marketing-os/db';

export interface TouchFacts {
  source: TouchSource;
  /**
   * What happened, unique per source and contact (`lead:<id>`, `import:<id>`, a conversation): the same one is
   * stored once.
   */
  ref: string;
  occurredAt: Date;
  /** This business's own campaign and ad. */
  campaignId?: string | null;
  adId?: string | null;
  metaCampaignId?: string | null;
  metaAdsetId?: string | null;
  metaAdId?: string | null;
  utm?: TouchUtm;
}

/** The row of a touch. */
export function touchRow(businessId: string, contactId: string, id: string, touch: TouchFacts) {
  return {
    id,
    businessId,
    contactId,
    source: touch.source,
    ref: touch.ref,
    occurredAt: touch.occurredAt,
    campaignId: touch.campaignId ?? null,
    adId: touch.adId ?? null,
    metaCampaignId: touch.metaCampaignId ?? null,
    metaAdsetId: touch.metaAdsetId ?? null,
    metaAdId: touch.metaAdId ?? null,
    utm: { ...touch.utm },
  };
}

/** `data.touch` of the timeline entry, the same for every source. */
export function touchData(id: string, touch: TouchFacts) {
  return {
    id,
    source: touch.source,
    occurredAt: touch.occurredAt.toISOString(),
    campaignId: touch.campaignId ?? null,
    adId: touch.adId ?? null,
    metaCampaignId: touch.metaCampaignId ?? null,
    metaAdsetId: touch.metaAdsetId ?? null,
    metaAdId: touch.metaAdId ?? null,
    // Undefined ones left out: this is stored as JSON.
    utm: Object.fromEntries(
      Object.entries(touch.utm ?? {}).flatMap(([name, value]) =>
        value === undefined ? [] : [[name, value]],
      ),
    ) as Record<string, string>,
  };
}

/** A stored touch as the API shows it. */
export function toTouchView(row: ContactTouch): ContactTouchView {
  const utm = touchUtmSchema.safeParse(row.utm);
  return { ...touchData(row.id, { ...row, utm: {} }), utm: utm.success ? utm.data : {} };
}

/** This business's campaign and ad behind Meta's IDs; the ad knows its campaign best. */
export async function ownCampaignOf(
  tx: TenantTransaction,
  ids: { metaCampaignId?: string | null; metaAdId?: string | null },
): Promise<{ campaignId: string | null; adId: string | null }> {
  const metaAdId = ids.metaAdId ?? null;
  if (metaAdId !== null) {
    const ad = await tx.ad.findFirst({
      where: { metaAdId },
      select: { id: true, adSet: { select: { campaignId: true } } },
    });
    if (ad !== null) return { campaignId: ad.adSet.campaignId, adId: ad.id };
  }
  const metaCampaignId = ids.metaCampaignId ?? null;
  if (metaCampaignId === null) return { campaignId: null, adId: null };
  const campaign = await tx.campaign.findFirst({ where: { metaCampaignId }, select: { id: true } });
  return { campaignId: campaign?.id ?? null, adId: null };
}
