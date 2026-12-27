/**
 * Sending the images of a campaign draft to the ad account's image library (Week 3 plan day 18; D28).
 *
 * - Each image goes to Meta once per ad account: `meta_ad_images` keeps Meta's hash. An image chosen again,
 *   in this draft or another one, is not sent again.
 * - A save of step 3 notes the images that keep Meta's rules (`queueAdImages`, in the save's own
 *   transaction) and queues one job; the worker sends them (`createAdImages`). The person never waits for it.
 * - One job at a time sends an image: it claims the row first. The same job may go on after a crash,
 *   another one only once the claim is old.
 * - Meta refusing the file is final (`refused`, shown in step 3); an outage, a rate limit or a storage
 *   problem puts the image back to `waiting` and the job tries again.
 *
 * The image library holds files only: no ad, no spend, and nothing anyone outside the ad account sees.
 */
import { MetaApiError, uploadAdImage } from '@marketing-os/connector-meta';
import { getContext, recordActivity, type Logger } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { enqueueInTransaction } from '@marketing-os/queue';
import {
  sendableImages,
  type AdFacts,
  type AdImageStatus,
  type AdMedia,
  type StoredAdData,
} from './ad-rules.js';
import type { MetaConnections } from './connections.js';
import { storedStepsSchema } from './draft-store.js';
import { metaCallError } from './errors.js';
import { metaAdImagesSendJob } from './jobs.js';

/** After this long another job may take over an image that was being sent (the upload times out sooner). */
export const AD_IMAGE_CLAIM_MS = 5 * 60 * 1000;

/**
 * What the media library (Developer B's module, D22) says about these items. Read by asset ID in the
 * current business; deleted items are left out. Never writes, never leaves this package.
 */
export async function readAdMedia(
  ids: readonly string[],
): Promise<Map<string, AdMedia & { storageKey: string }>> {
  if (ids.length === 0) return new Map();
  const rows = await getContext().db.mediaAsset.findMany({
    where: { id: { in: [...new Set(ids)] }, deletedAt: null },
    select: {
      id: true,
      kind: true,
      status: true,
      contentType: true,
      sizeBytes: true,
      width: true,
      height: true,
      storageKey: true,
    },
  });
  return new Map(rows.map(({ id, ...media }) => [id, media]));
}

/** Where the images are on their way to this ad account. */
export async function readAdImageStatuses(
  adAccountExternalId: string,
  ids: readonly string[],
): Promise<AdFacts['images']> {
  if (ids.length === 0) return new Map();
  const rows = await getContext().db.metaAdImage.findMany({
    where: { adAccountExternalId, mediaAssetId: { in: [...new Set(ids)] } },
    select: { mediaAssetId: true, status: true },
  });
  return new Map(
    rows.map((row): [string, AdImageStatus] => [
      row.mediaAssetId,
      row.status === 'sending' ? 'waiting' : row.status,
    ]),
  );
}

/** In the transaction that saves step 3: notes its images and queues the job when one is still to go. */
export async function queueAdImages(
  tx: TenantTransaction,
  draft: { id: string; adAccountExternalId: string },
  data: StoredAdData,
  media: AdFacts['media'],
  /** The person picked the images just now: one Facebook refused before gets another chance. */
  pickedNow: boolean,
): Promise<void> {
  const ids = sendableImages(data, media);
  if (ids.length === 0) return;
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();
  const { adAccountExternalId } = draft;
  const mine = { adAccountExternalId, mediaAssetId: { in: ids } };
  await tx.metaAdImage.createMany({
    data: ids.map((mediaAssetId) => ({ businessId, adAccountExternalId, mediaAssetId })),
    skipDuplicates: true,
  });
  if (pickedNow) {
    await tx.metaAdImage.updateMany({
      where: { ...mine, status: 'refused' },
      data: { status: 'waiting' },
    });
  }
  const open = await tx.metaAdImage.count({
    where: { ...mine, status: { in: ['waiting', 'sending'] } },
  });
  if (open === 0) return;
  await enqueueInTransaction(tx, metaAdImagesSendJob, {
    businessId,
    correlationId: ctx.correlationId,
    draftId: draft.id,
  });
}

export interface AdImagesOptions {
  connections: Pick<MetaConnections, 'withMeta'>;
  /** The clean file of the media library, by its key in this business's storage (the worker passes it). */
  readFile: (storageKey: string) => Promise<Uint8Array>;
  now?: () => Date;
}

export interface AdImagesSent {
  sent: number;
  refused: number;
  /** Already there, being sent by another job, or no longer in the draft. */
  skipped: number;
}

export interface AdImages {
  /** Sends the draft's images that are not at Meta yet. Throws when it should be tried again. */
  sendForDraft(input: { draftId: string; jobId: string; logger: Logger }): Promise<AdImagesSent>;
}

export function createAdImages(options: AdImagesOptions): AdImages {
  const now = options.now ?? (() => new Date());

  async function claim(where: { adAccountExternalId: string; mediaAssetId: string }, by: string) {
    const at = now();
    const { count } = await getContext().db.metaAdImage.updateMany({
      where: {
        ...where,
        OR: [
          { status: 'waiting' },
          { status: 'sending', claimedBy: by },
          { status: 'sending', claimedAt: { lt: new Date(at.getTime() - AD_IMAGE_CLAIM_MS) } },
        ],
      },
      data: { status: 'sending', claimedBy: by, claimedAt: at },
    });
    return count === 1;
  }

  return {
    async sendForDraft({ draftId, jobId, logger }) {
      const { db } = getContext();
      const outcome: AdImagesSent = { sent: 0, refused: 0, skipped: 0 };
      const draft = await db.campaignDraft.findFirst({ where: { id: draftId, deletedAt: null } });
      const data = draft === null ? undefined : storedStepsSchema.parse(draft.steps).ad?.data;
      if (draft === null || data === undefined) return outcome;
      const media = await readAdMedia(data.cards.map((card) => card.mediaId));

      for (const mediaAssetId of sendableImages(data, media)) {
        const file = media.get(mediaAssetId);
        const image = { adAccountExternalId: draft.adAccountExternalId, mediaAssetId };
        if (file === undefined || !(await claim(image, jobId))) {
          outcome.skipped += 1;
          continue;
        }
        const finish = (
          status: 'sent' | 'refused' | 'waiting',
          more: { imageHash?: string; sentAt?: Date } = {},
        ) =>
          db.$transaction(async (tx) => {
            const written = await tx.metaAdImage.updateMany({
              where: { ...image, status: 'sending', claimedBy: jobId },
              data: { status, claimedBy: null, claimedAt: null, ...more },
            });
            if (written.count !== 1 || status === 'waiting') return;
            await recordActivity(
              status === 'sent' ? 'ads.image_uploaded' : 'ads.image_refused',
              { type: 'media_asset', id: mediaAssetId },
              null,
              { adAccountExternalId: image.adAccountExternalId, draftId },
              tx,
            );
          });
        try {
          const bytes = await options.readFile(file.storageKey);
          const imageHash = await options.connections.withMeta((token, client) =>
            uploadAdImage(client, token, image.adAccountExternalId, bytes),
          );
          await finish('sent', { imageHash, sentAt: now() });
          outcome.sent += 1;
        } catch (error) {
          if (error instanceof MetaApiError && error.kind === 'unknown') {
            // Meta looked at the request and said no: the same file again will not change that.
            logger.warn(
              { mediaAssetId, code: error.info.code, subcode: error.info.subcode },
              'meta refused an ad image',
            );
            await finish('refused');
            outcome.refused += 1;
            continue;
          }
          await finish('waiting');
          throw metaCallError(error);
        }
      }
      return outcome;
    },
  };
}
