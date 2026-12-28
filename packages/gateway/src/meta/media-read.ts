/**
 * The ONE place the Ads code reads Developer B's media table (D22, D28).
 *
 * TODO(getMediaForAds): Developer B will export `getMediaForAds(ctx, mediaIds)` from her Media module
 * (this business only, read-only; id, mimeType, sizeBytes, width, height, status, storageKey). When it is
 * on main, delete the function below and import hers instead: `readAdMedia` and everything after it stay
 * as they are. media-read.test.ts fails if any other file of this package reads the table.
 *
 * What stays with Ads: whether Meta takes the image (JPG or PNG, size, shape, ready) is decided in
 * ad-rules.ts. `storageKey` is for the worker that sends the file; it never leaves the server.
 */
import { getContext, type ExecutionContext } from '@marketing-os/core';
import type { AdMedia } from './ad-rules.js';

interface MediaForAds {
  id: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  status: AdMedia['status'];
  storageKey: string;
}

async function getMediaForAds(
  ctx: ExecutionContext,
  mediaIds: readonly string[],
): Promise<MediaForAds[]> {
  const rows = await ctx.db.mediaAsset.findMany({
    where: { id: { in: [...mediaIds] }, deletedAt: null },
    select: {
      id: true,
      contentType: true,
      sizeBytes: true,
      width: true,
      height: true,
      status: true,
      storageKey: true,
    },
  });
  return rows.map(({ contentType, ...row }) => ({ ...row, mimeType: contentType }));
}

/** What the media library says about these items of the current business; deleted ones are left out. */
export async function readAdMedia(
  ids: readonly string[],
): Promise<Map<string, AdMedia & { storageKey: string }>> {
  if (ids.length === 0) return new Map();
  const media = await getMediaForAds(getContext(), [...new Set(ids)]);
  return new Map(
    media.map(({ id, mimeType, ...item }) => [
      id,
      { ...item, contentType: mimeType, kind: mimeType.startsWith('video/') ? 'video' : 'image' },
    ]),
  );
}
