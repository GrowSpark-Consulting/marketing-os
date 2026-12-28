/**
 * The media library's answer to the Ads module (D22, D28), so that Ads does not read the library's
 * table itself. Whether Facebook accepts an image is decided in Ads, not here.
 */
import type { MediaStatus } from '@marketing-os/contracts';
import type { ExecutionContext } from '@marketing-os/core';

export type MediaForAds = {
  id: string;
  mimeType: string;
  /** Null while an item is being processed, or when its size could not be read. */
  width: number | null;
  height: number | null;
  /** The original file's size, in bytes. */
  sizeBytes: number;
  status: MediaStatus;
  /** Server only: for `packages/storage`. Never put it in an API answer, a log or a job payload. */
  storageKey: string;
};

/**
 * The items with these IDs in the context's business, each once, in the order asked for. An ID that is
 * unknown, deleted or another business's is left out, without a hint which of these it is. Read-only.
 */
export async function getMediaForAds(
  ctx: ExecutionContext,
  mediaIds: readonly string[],
): Promise<MediaForAds[]> {
  const ids = [...new Set(mediaIds)];
  if (ids.length === 0) return [];
  const rows = await ctx.db.mediaAsset.findMany({
    where: { id: { in: ids }, deletedAt: null },
    select: {
      id: true,
      contentType: true,
      width: true,
      height: true,
      sizeBytes: true,
      status: true,
      storageKey: true,
    },
  });
  const found = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = found.get(id);
    if (row === undefined) return [];
    const { contentType, ...rest } = row;
    return [{ ...rest, mimeType: contentType }];
  });
}
