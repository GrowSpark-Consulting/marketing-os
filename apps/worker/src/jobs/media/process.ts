/**
 * Handler of `media.process` (Week 2 plan day 12; D22):
 * 1. Reads the first bytes of the uploaded object in `media-incoming` (private).
 * 2. Verifies the real MIME type via magic bytes (`file-type`) matches the declared contentType.
 * 3. For images: turns the picture upright (the EXIF orientation is dropped with the rest), strips
 *    EXIF/GPS metadata (sharp default without withMetadata()), writes the clean original + a 320 px
 *    WebP thumbnail to `media` (public).
 * 4. For MP4 videos: copies the file to `media` (public) piece by piece, clearing the metadata boxes on
 *    the way (mp4-metadata.ts); V1 has no ffmpeg, so thumbnailKey stays null.
 * 5. Deletes the `media-incoming` objects once the asset is ready or failed.
 *
 * A file that cannot be decoded fails at once with a reason; an outage is retried, and the last
 * attempt marks the asset failed. A worker that crashes twice cannot do that: cleanup.ts does, a day later.
 * Two runs may overlap (a worker that lost its lock goes on): each has its own copy, and only the first to
 * end changes the asset.
 *
 * Logs and the activity log hold IDs, types and counts only, never the file name
 * (docs/api/storage-conventions.md §8).
 */
import { randomUUID } from 'node:crypto';
import { MEDIA_FILE_TYPES } from '@marketing-os/contracts';
import { recordActivity, ServiceUnavailableError, type ExecutionContext } from '@marketing-os/core';
import { defineJob, mediaProcessJob } from '@marketing-os/queue';
import {
  assertKeyInBusiness,
  WRITE_PIECE_BYTES,
  type RangeStorage,
  type Storage,
  type StorageKey,
} from '@marketing-os/storage';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { clearBoxes, findMp4Metadata, type MetadataBox, type ReadExactly } from './mp4-metadata.js';

const HEAD_BYTES = 4100;
const THUMB_WIDTH = 320;
/** Above every phone camera (108 MP); stops a small file that unpacks into gigabytes. */
const MAX_PIXELS = 120_000_000;

const EXT_BY_MIME: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
};

/** Shown to the user as `failureReason`. */
export const MEDIA_FAILURES = Object.freeze({
  wrong_type: 'The file contents do not match the declared file type.',
  unreadable: 'This file could not be opened. It may be damaged. Export it again and upload it.',
  not_processed: 'We could not prepare this file. Please upload it again.',
});
type MediaFailure = keyof typeof MEDIA_FAILURES;

type StoredAsset = { id: string; kind: 'image' | 'video'; contentType: string };

interface CleanImage {
  original: Buffer;
  thumbnail: Buffer;
  width: number;
  height: number;
}

/** The clean original and its thumbnail; null when the file cannot be decoded. */
async function cleanImage(raw: Uint8Array, contentType: string): Promise<CleanImage | null> {
  const limits = { limitInputPixels: MAX_PIXELS, failOn: 'error' as const };
  try {
    const { pages = 1 } = await sharp(raw, limits).metadata();
    const animated = pages > 1;
    // sharp drops EXIF/GPS/IPTC metadata by default when withMetadata() is not called (D22).
    let pipeline = sharp(raw, { ...limits, animated });
    if (!animated) pipeline = pipeline.autoOrient();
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
        return null;
    }
    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    const thumbnail = await sharp(raw, { ...limits, animated: false })
      .autoOrient()
      .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    // An animation is one tall strip of frames: its height is one frame's.
    return {
      original: data,
      thumbnail,
      width: info.width,
      height: info.pageHeight ?? info.height,
    };
  } catch {
    return null;
  }
}

/** The video without its metadata, one piece in memory at a time. */
async function* cleanPieces(
  read: ReadExactly,
  sizeBytes: number,
  metadata: readonly MetadataBox[],
): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < sizeBytes; at += WRITE_PIECE_BYTES) {
    const piece = await read(at, Math.min(WRITE_PIECE_BYTES, sizeBytes - at));
    clearBoxes(piece, at, metadata);
    yield piece;
  }
}

/** One at a time per worker, so that several uploads together do not add up in memory. */
let videoTurn: Promise<unknown> = Promise.resolve();
function oneVideoAtATime<T>(work: () => Promise<T>): Promise<T> {
  const mine = videoTurn.then(work, work);
  videoTurn = mine.catch(() => undefined);
  return mine;
}

/** False when the asset is no longer processing: then nothing is changed. */
export async function failAsset(
  ctx: ExecutionContext,
  asset: Pick<StoredAsset, 'id' | 'contentType'>,
  failure: MediaFailure,
  detected: string | null = null,
): Promise<boolean> {
  return ctx.db.$transaction(async (tx) => {
    const { count } = await tx.mediaAsset.updateMany({
      where: { id: asset.id, status: 'processing' },
      data: { status: 'failed', failureReason: MEDIA_FAILURES[failure] },
    });
    if (count === 0) return false;
    await recordActivity(
      'media.failed',
      { type: 'media_asset', id: asset.id },
      null,
      { reason: failure, declared: asset.contentType, detected },
      tx,
    );
    return true;
  });
}

export function mediaProcessHandler(deps: { storage: Storage & RangeStorage }) {
  return defineJob(mediaProcessJob, async ({ payload, ctx, willRetry }) => {
    const asset = await ctx.db.mediaAsset.findFirst({
      where: { id: payload.mediaId, deletedAt: null },
    });
    if (asset === null || asset.status !== 'processing') {
      return { status: 'skipped' as const };
    }
    const incomingKey = assertKeyInBusiness(asset.storageKey, ctx.requireBusinessId());
    const name = `original.${EXT_BY_MIME[asset.contentType] ?? 'bin'}`;
    /** This run's private copy of a video. */
    let copyKey: StorageKey | undefined;
    // The upload and every copy, once the asset has ended: no other run needs them then. Left behind only when
    // storage is down: the scheduled clean-up removes them (cleanup.ts).
    const deleteIncoming = () =>
      deps.storage.deleteObject('media-incoming', asset.id).catch(() => undefined);

    async function fail(failure: MediaFailure, detected?: string | null) {
      const failed = await failAsset(ctx, asset as StoredAsset, failure, detected ?? null);
      await deleteIncoming();
      return { status: failed ? ('failed' as const) : ('skipped' as const) };
    }

    try {
      // A video is read several times, and the signed link can still replace the upload meanwhile: what is
      // checked and published is a private copy that no link can write.
      if (asset.kind === 'video') {
        copyKey = await deps.storage.copy(incomingKey, {
          area: 'media-incoming',
          objectId: asset.id,
          name: `checked-${randomUUID()}`,
        });
      }
      const sourceKey = copyKey ?? incomingKey;
      const head = await deps.storage.readHead(sourceKey, HEAD_BYTES);
      const detected = await fileTypeFromBuffer(head);
      const allowed = MEDIA_FILE_TYPES.some((rule) => rule.contentType === asset.contentType);
      if (!allowed || detected?.mime !== asset.contentType) {
        return await fail('wrong_type', detected?.mime);
      }

      let ready: {
        storageKey: StorageKey;
        thumbnailKey: StorageKey | null;
        width?: number;
        height?: number;
      };
      if (asset.kind === 'image') {
        const image = await cleanImage(await deps.storage.read(sourceKey), asset.contentType);
        if (image === null) return await fail('unreadable', detected.mime);
        const target = { area: 'media' as const, objectId: asset.id };
        ready = {
          storageKey: await deps.storage.write(
            { ...target, name, contentType: asset.contentType },
            image.original,
          ),
          thumbnailKey: await deps.storage.write(
            { ...target, name: 'thumb-320.webp', contentType: 'image/webp' },
            image.thumbnail,
          ),
          width: image.width,
          height: image.height,
        };
      } else {
        const key = await oneVideoAtATime(async () => {
          const read: ReadExactly = async (start, length) => {
            const bytes = await deps.storage.readRange(sourceKey, start, length);
            // A short answer would shift everything after it.
            if (bytes.byteLength !== length) throw new ServiceUnavailableError();
            return bytes;
          };
          const metadata = await findMp4Metadata(read, asset.sizeBytes);
          if (metadata === null) return null;
          return deps.storage.writePieces(
            { area: 'media', objectId: asset.id, name, contentType: asset.contentType },
            cleanPieces(read, asset.sizeBytes, metadata),
          );
        });
        if (key === null) return await fail('unreadable', detected.mime);
        ready = { storageKey: key, thumbnailKey: null };
      }

      const saved = await ctx.db.$transaction(async (tx) => {
        const { count } = await tx.mediaAsset.updateMany({
          where: { id: asset.id, status: 'processing' },
          data: { status: 'ready', failureReason: null, ...ready },
        });
        if (count === 0) return false;
        await recordActivity(
          'media.processed',
          { type: 'media_asset', id: asset.id },
          null,
          { kind: asset.kind, contentType: asset.contentType },
          tx,
        );
        return true;
      });
      await deleteIncoming();
      return { status: saved ? ('ready' as const) : ('skipped' as const) };
    } catch (error) {
      // The first error is the one to report, also when saying so fails too.
      if (!willRetry(error)) await fail('not_processed').catch(() => undefined);
      // The next try makes its own copy.
      else if (copyKey !== undefined) await deps.storage.delete(copyKey).catch(() => undefined);
      throw error;
    }
  });
}
