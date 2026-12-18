/**
 * Handler of `media.process` (Week 2 plan day 12; D22):
 * 1. Reads the first bytes of the uploaded object in `media-incoming` (private).
 * 2. Verifies the real MIME type via magic bytes (`file-type`) matches the declared contentType.
 * 3. For images: strips EXIF/GPS metadata (sharp default without withMetadata()), writes the
 *    sanitized original + a 320 px WebP thumbnail to `media` (public).
 * 4. For MP4 videos: copies to `media` (public); V1 has no ffmpeg, so thumbnailKey stays null.
 * 5. Deletes the `media-incoming` object in all cases (ready or failed).
 */
import { MEDIA_FILE_TYPES } from '@marketing-os/contracts';
import { recordActivity } from '@marketing-os/core';
import { defineJob, mediaProcessJob } from '@marketing-os/queue';
import type { Storage, StorageKey } from '@marketing-os/storage';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';

const HEAD_BYTES = 4100;
const THUMB_WIDTH = 320;

const EXT_BY_MIME: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
};

async function encodeCleanImage(
  raw: Uint8Array,
  contentType: string,
): Promise<{ buffer: Buffer; width: number | null; height: number | null }> {
  const metadata = await sharp(raw).metadata();
  const width = metadata.width ?? null;
  const height = metadata.height ?? null;

  // sharp drops EXIF/GPS/IPTC metadata by default when withMetadata() is not called (D22).
  let pipeline = sharp(raw, { animated: contentType === 'image/gif' });
  switch (contentType) {
    case 'image/jpeg':
      pipeline = pipeline.jpeg({ quality: 90 });
      break;
    case 'image/png':
      pipeline = pipeline.png();
      break;
    case 'image/webp':
      pipeline = pipeline.webp({ quality: 90 });
      break;
    case 'image/gif':
      pipeline = pipeline.gif();
      break;
    default:
      throw new Error(`Unsupported image type: ${contentType}`);
  }

  const buffer = await pipeline.toBuffer();
  return { buffer, width, height };
}

export function mediaProcessHandler(deps: { storage: Storage }) {
  return defineJob(mediaProcessJob, async ({ payload, ctx }) => {
    const asset = await ctx.db.mediaAsset.findFirst({
      where: { id: payload.mediaId, deletedAt: null },
    });
    if (asset === null || asset.status !== 'processing') {
      return { status: 'skipped' as const };
    }

    const incomingKey = asset.storageKey as StorageKey;
    const head = await deps.storage.readHead(incomingKey, HEAD_BYTES);
    const detected = await fileTypeFromBuffer(head);
    const allowed = MEDIA_FILE_TYPES.some((rule) => rule.contentType === asset.contentType);

    if (!allowed || detected === undefined || detected.mime !== asset.contentType) {
      await ctx.db.mediaAsset.update({
        where: { id: asset.id },
        data: {
          status: 'failed',
          failureReason: 'The file contents do not match the declared file type.',
        },
      });
      await recordActivity(
        'media.failed',
        { type: 'media_asset', id: asset.id },
        null,
        { fileName: asset.fileName, declared: asset.contentType, detected: detected?.mime ?? null },
        ctx.db,
      );
      await deps.storage.delete(incomingKey).catch(() => undefined);
      return { status: 'failed' as const };
    }

    const ext = EXT_BY_MIME[asset.contentType] ?? 'bin';
    if (asset.kind === 'image') {
      const raw = await deps.storage.read(incomingKey);
      const { buffer: cleanBuffer, width, height } = await encodeCleanImage(
        raw,
        asset.contentType,
      );
      const thumbBuffer = await sharp(raw, { animated: false })
        .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();

      const publicKey = await deps.storage.write(
        {
          area: 'media',
          objectId: asset.id,
          name: `original.${ext}`,
          contentType: asset.contentType,
        },
        cleanBuffer,
      );
      const thumbKey = await deps.storage.write(
        {
          area: 'media',
          objectId: asset.id,
          name: 'thumb-320.webp',
          contentType: 'image/webp',
        },
        thumbBuffer,
      );

      await ctx.db.mediaAsset.update({
        where: { id: asset.id },
        data: {
          status: 'ready',
          storageKey: publicKey,
          thumbnailKey: thumbKey,
          width,
          height,
          failureReason: null,
        },
      });
    } else {
      const publicKey = await deps.storage.copy(incomingKey, {
        area: 'media',
        objectId: asset.id,
        name: `original.${ext}`,
      });
      await ctx.db.mediaAsset.update({
        where: { id: asset.id },
        data: {
          status: 'ready',
          storageKey: publicKey,
          thumbnailKey: null,
          failureReason: null,
        },
      });
    }

    await recordActivity(
      'media.processed',
      { type: 'media_asset', id: asset.id },
      null,
      { fileName: asset.fileName, kind: asset.kind },
      ctx.db,
    );
    await deps.storage.delete(incomingKey).catch(() => undefined);
    return { status: 'ready' as const };
  });
}
