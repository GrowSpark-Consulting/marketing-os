/**
 * Handler of `media.cleanup` (docs/api/storage-conventions.md §4.5 and §6; D22), queued through
 * scheduleTask so it shows in Module 6:
 * - `stage: upload`, an hour after the upload link: an upload never completed leaves the library and its
 *   object is removed. For a processed file it removes what storage would not delete at the time.
 * - `stage: stuck`, a day after the upload was completed: an item still processing has failed. The queue gives
 *   up on a job whose worker crashed twice without calling its handler, and nothing else would end it.
 * - `stage: files`, 30 days after a delete: the public original and thumbnail are removed.
 */
import { recordActivity } from '@marketing-os/core';
import { MEDIA_DELETED_FILES_KEPT_MS, defineJob, mediaCleanupJob } from '@marketing-os/queue';
import type { Storage } from '@marketing-os/storage';
import { failAsset } from './process.js';

export type MediaCleanupResult = { outcome: 'expired' | 'failed' | 'deleted' | 'kept' | 'gone' };

export function mediaCleanupHandler(deps: {
  storage: Pick<Storage, 'deleteObject'>;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  return defineJob(mediaCleanupJob, async ({ payload, ctx }): Promise<MediaCleanupResult> => {
    const asset = await ctx.db.mediaAsset.findFirst({ where: { id: payload.mediaId } });
    if (asset === null) return { outcome: 'gone' };

    if (payload.stage === 'upload') {
      if (asset.status === 'processing') return { outcome: 'kept' };
      if (asset.status !== 'uploading') {
        await deps.storage.deleteObject('media-incoming', asset.id);
        return { outcome: 'kept' };
      }
      // The state first, only if still uploading: a complete at the same moment either wins (the file
      // is kept) or gets 404. A retry after a storage outage finds it deleted and removes the object.
      if (asset.deletedAt === null) {
        const expired = await ctx.db.$transaction(async (tx) => {
          const { count } = await tx.mediaAsset.updateMany({
            where: { id: asset.id, status: 'uploading', deletedAt: null },
            data: { deletedAt: now() },
          });
          if (count === 0) return false;
          await recordActivity(
            'media.upload_expired',
            { type: 'media_asset', id: asset.id },
            null,
            { contentType: asset.contentType },
            tx,
          );
          return true;
        });
        if (!expired) return { outcome: 'kept' };
      }
      await deps.storage.deleteObject('media-incoming', asset.id);
      return { outcome: 'expired' };
    }

    if (payload.stage === 'stuck') {
      const failed = await failAsset(ctx, asset, 'not_processed');
      // Always: a retry after a storage outage finds the item failed already, and the files still there.
      await deps.storage.deleteObject('media-incoming', asset.id);
      return { outcome: failed ? 'failed' : 'kept' };
    }

    // A minute of slack: the task may start slightly early on another machine's clock.
    const due =
      asset.deletedAt !== null &&
      asset.deletedAt.getTime() + MEDIA_DELETED_FILES_KEPT_MS <= now().getTime() + 60_000;
    if (!due) return { outcome: 'kept' };
    await deps.storage.deleteObject('media-incoming', asset.id);
    await deps.storage.deleteObject('media', asset.id);
    return { outcome: 'deleted' };
  });
}
