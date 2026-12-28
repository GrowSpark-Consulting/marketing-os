/**
 * The video of a campaign draft on its way to the ad account (Week 4 plan day 22; D32).
 *
 * - Each video goes to Meta once per ad account: `meta_ad_videos` keeps Meta's ID. A video chosen again, in this
 *   draft or another one, is not sent again.
 * - A save of step 3 notes the video and starts one hidden scheduled task for it (`queueAdVideo`, in the save's
 *   own transaction). That task takes it from `waiting` to `ready` or `failed` in the worker, repeating itself:
 *   it sends the file, then asks Meta every now and then whether the video is prepared.
 * - The file is passed on piece by piece (PIECE_BYTES), never held whole, and one worker sends one video at a
 *   time. An upload that stopped goes on from the byte Meta has.
 * - An outage is tried again, less and less often, for a day. A refusal is final, in our words.
 * - A campaign that waits for the video lets go of its job; the task starts it again when the video is ready.
 */
import { AD_STEP_LIMITS, type AdVideoStatus } from '@marketing-os/contracts';
import {
  explainVideoError,
  finishVideoUpload,
  MetaApiError,
  readVideoStatus,
  readVideoThumbnails,
  sendVideoFile,
  startVideoUpload,
  uploadAdImage,
  videoUploadMayWork,
} from '@marketing-os/connector-meta';
import {
  ConflictError,
  getContext,
  NotFoundError,
  recordActivity,
  ServiceUnavailableError,
  type Logger,
} from '@marketing-os/core';
import type { SafeFetcher } from '@marketing-os/core/fetch';
import type { MetaAdVideo, TenantTransaction } from '@marketing-os/db';
import { enqueueInTransaction, scheduleTask } from '@marketing-os/queue';
import { z } from 'zod';
import { videoProblem, type AdFacts, type AdVideoFacts, type StoredAdData } from './ad-rules.js';
import type { MetaConnections } from './connections.js';
import { storedStepsSchema } from './draft-store.js';
import { metaCallError } from './errors.js';
import { metaAdVideoJob, metaCampaignPublishJob } from './jobs.js';
import { repeatTask } from './lead-tasks.js';
import { readAdMedia } from './media-read.js';
import { readMp4Facts, type ReadRange, type VideoFacts } from './mp4.js';

/** What one upload holds of the file at a time. */
export const PIECE_BYTES = 4 * 1024 * 1024;
/** After this long without a sign of life another job may take over the upload. */
export const AD_VIDEO_CLAIM_MS = 5 * 60 * 1000;
/** On its way for longer than this: given up. */
export const AD_VIDEO_GIVE_UP_MS = 24 * 60 * 60 * 1000;
const HEARTBEAT_MS = 20 * 1000;
const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** Meta prepares a short video in a minute, a long one in many. */
const nextLook = (passedMs: number) =>
  passedMs < 2 * MINUTE ? 10 * SECOND : passedMs < 10 * MINUTE ? 30 * SECOND : 2 * MINUTE;
const nextTry = (troubles: number) => Math.min(30 * SECOND * 2 ** troubles, 15 * MINUTE);

// ---- Rules ----------------------------------------------------------------------------------------------

const LIMITS = AD_STEP_LIMITS.video;
const TOLERANCE = 0.01;

/** What stops Facebook from taking a video of this length and shape. What is not known is not judged. */
export function videoLimitProblem({ durationMs, width, height }: VideoFacts): string | null {
  if (durationMs !== null && durationMs < LIMITS.minDurationMs) {
    return 'This video is shorter than 1 second. Choose a longer one.';
  }
  if (durationMs !== null && durationMs > LIMITS.maxDurationMs) {
    return `This video is too long. Facebook takes up to ${String(LIMITS.maxDurationMs / MINUTE)} minutes.`;
  }
  if (width === null || height === null) return null;
  if (width < LIMITS.minWidthPx) {
    return `This video is too small. Use one at least ${String(LIMITS.minWidthPx)} pixels wide.`;
  }
  const ratio = width / height;
  if (ratio < LIMITS.ratioMin * (1 - TOLERANCE)) {
    return 'This video is too tall. Use one up to 9:16 (a phone held upright).';
  }
  if (ratio > LIMITS.ratioMax * (1 + TOLERANCE)) {
    return 'This video is too wide. Use one up to 16:9.';
  }
  return null;
}

// ---- In the API: notes and reads ------------------------------------------------------------------------

export const shownVideoStatus = (status: MetaAdVideo['status']): AdVideoStatus =>
  status === 'uploading' ? 'waiting' : status;

export const findAdVideo = (
  adAccountExternalId: string,
  mediaAssetId: string,
  db: Pick<TenantTransaction, 'metaAdVideo'> = getContext().db,
): Promise<MetaAdVideo | null> =>
  db.metaAdVideo.findFirst({ where: { adAccountExternalId, mediaAssetId } });

/** Where the draft's video is on its way; null: none chosen, or not sent yet. */
export async function readAdVideo(
  adAccountExternalId: string,
  mediaAssetId: string | undefined,
): Promise<AdVideoFacts | null> {
  if (mediaAssetId === undefined) return null;
  const row = await findAdVideo(adAccountExternalId, mediaAssetId);
  if (row === null) return null;
  const { status, failureReason: reason, durationMs, width, height } = row;
  return { status: shownVideoStatus(status), reason, durationMs, width, height };
}

/** Notes the video for this ad account and starts its task; once, however often it is asked. */
export async function ensureAdVideo(
  tx: TenantTransaction,
  adAccountExternalId: string,
  mediaAssetId: string,
  at: Date,
  /** One that failed gets another chance: the person picked it again. */
  again = false,
): Promise<void> {
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();
  const mine = { adAccountExternalId, mediaAssetId };
  const { count: created } = await tx.metaAdVideo.createMany({
    data: [{ businessId, ...mine, startedAt: at }],
    skipDuplicates: true,
  });
  const { count: reset } = again
    ? await tx.metaAdVideo.updateMany({
        where: { ...mine, status: 'failed' },
        data: {
          status: 'waiting',
          metaVideoId: null,
          uploadUrl: null,
          failureReason: null,
          troubles: 0,
          startedAt: at,
          uploadedAt: null,
        },
      })
    : { count: 0 };
  if (created + reset === 0) return;
  const row = await findAdVideo(adAccountExternalId, mediaAssetId, tx);
  if (row === null) return;
  await scheduleTask(
    tx,
    metaAdVideoJob,
    { businessId, correlationId: ctx.correlationId, videoId: row.id },
    { runAt: at, module: 'meta_ads', title: 'Send a video to Facebook', hidden: true },
  );
}

/** In the transaction that saves a step: the video of step 3, when nothing is wrong with the file. */
export async function queueAdVideo(
  tx: TenantTransaction,
  draft: { adAccountExternalId: string },
  data: StoredAdData,
  media: AdFacts['media'],
  pickedNow: boolean,
  at: Date,
): Promise<void> {
  if (data.format !== 'single_video' || data.video === null) return;
  const { mediaId } = data.video;
  if (videoProblem(media.get(mediaId)) !== null) return;
  await ensureAdVideo(tx, draft.adAccountExternalId, mediaId, at, pickedNow);
}

/** Starts the campaigns that wait for this video again: it is ready, or it never will be. */
async function wakeCampaigns(tx: TenantTransaction, video: MetaAdVideo): Promise<void> {
  const ctx = getContext();
  const waiting = await tx.campaign.findMany({
    where: {
      adAccountExternalId: video.adAccountExternalId,
      status: 'waiting_for_images',
      // Held: it is sending images right now, and looks at the video itself.
      leaseUntil: null,
      OR: [{ changeStatus: null }, { changeStatus: { not: 'in_progress' } }],
    },
    select: { id: true, jobId: true, requestedByUserId: true, draft: { select: { steps: true } } },
  });
  for (const row of waiting) {
    const ad = storedStepsSchema.parse(row.draft.steps).ad?.data;
    if (ad?.format !== 'single_video' || ad.video?.mediaId !== video.mediaAssetId) continue;
    const { jobId } = await enqueueInTransaction(tx, metaCampaignPublishJob, {
      businessId: ctx.requireBusinessId(),
      correlationId: ctx.correlationId,
      ...(row.requestedByUserId === null ? {} : { userId: row.requestedByUserId }),
    });
    // Paused or taken over meanwhile: the job then finds nothing to do.
    await tx.campaign.updateMany({
      where: { id: row.id, jobId: row.jobId, status: 'waiting_for_images', leaseUntil: null },
      data: { status: 'publishing', jobId },
    });
  }
}

// ---- In the worker --------------------------------------------------------------------------------------

export interface AdVideosOptions {
  connections: Pick<MetaConnections, 'withMeta'>;
  /** A piece of a media file, by its key in this business's storage (the worker passes it). */
  readRange: (storageKey: string, start: number, length: number) => Promise<Uint8Array>;
  /** The safe fetcher: Meta's suggested pictures are public files. */
  files: Pick<SafeFetcher, 'fetch'>;
  now?: () => Date;
}

export interface AdVideoRun {
  videoId: string;
  taskId: string | undefined;
  jobId: string;
  willRetry: (error: unknown) => boolean;
  logger: Logger;
}

export interface AdVideos {
  /** One step further; the task repeats itself until the video is `ready` or `failed`. */
  advance(run: AdVideoRun): Promise<{ status: MetaAdVideo['status'] | 'gone'; again: boolean }>;
  /** Meta's hash of one of its suggested pictures, in the ad account's image library. Null: no longer offered. */
  thumbnailHash(video: MetaAdVideo, thumbnailId: string): Promise<string | null>;
}

/** Final, in words for the person. */
class Unusable extends Error {}
/** Another job has the upload now. */
class ClaimLost extends Error {}

const hashesSchema = z.record(z.string(), z.string());

const RECONNECT =
  'The Facebook connection does not work any more. Ask the Owner to reconnect it, then choose the video again.';

/** Worth another try by itself. */
const isOutage = (error: unknown) =>
  error instanceof MetaApiError
    ? error.kind === 'unavailable' || error.kind === 'rate_limited'
    : error instanceof ServiceUnavailableError;

/** Final failures in our words; null: a fault of ours. */
function reasonFor(error: unknown): string | null {
  if (error instanceof Unusable) return error.message;
  if (error instanceof MetaApiError) {
    switch (error.kind) {
      case 'token_expired':
        return RECONNECT;
      case 'permission_missing':
      case 'account_disabled':
        return 'Facebook does not let Marketing OS add videos to this ad account. Check the ad account in Connected Accounts, then choose the video again.';
      default:
        return explainVideoError(error.info.code);
    }
  }
  if (error instanceof NotFoundError) {
    return 'The file of this video cannot be found. Upload it to the media library again.';
  }
  return error instanceof ConflictError ? RECONNECT : null;
}

export function createAdVideos(options: AdVideosOptions): AdVideos {
  const now = options.now ?? (() => new Date());
  const { withMeta } = options.connections;
  const db = () => getContext().db;
  /** One upload at a time in this process: the other jobs of the worker go on beside it. */
  let sending = false;

  async function claim(video: MetaAdVideo, by: string): Promise<boolean> {
    const at = now();
    const { count } = await db().metaAdVideo.updateMany({
      where: {
        id: video.id,
        OR: [
          { status: 'waiting' },
          { status: 'uploading', claimedBy: by },
          { status: 'uploading', claimedAt: { lt: new Date(at.getTime() - AD_VIDEO_CLAIM_MS) } },
        ],
      },
      data: { status: 'uploading', claimedBy: by, claimedAt: at },
    });
    return count === 1;
  }
  /** Only while the upload is still this job's. */
  async function note(
    video: MetaAdVideo,
    by: string,
    data: Parameters<TenantTransaction['metaAdVideo']['updateMany']>[0]['data'],
  ): Promise<void> {
    const { count } = await db().metaAdVideo.updateMany({
      where: { id: video.id, status: 'uploading', claimedBy: by },
      data,
    });
    if (count !== 1) throw new ClaimLost();
  }

  async function* pieces(
    read: ReadRange,
    from: number,
    size: number,
    alive: () => Promise<void>,
  ): AsyncGenerator<Uint8Array> {
    for (let at = from; at < size;) {
      await alive();
      const piece = await read(at, Math.min(PIECE_BYTES, size - at));
      if (piece.byteLength === 0) throw new ServiceUnavailableError();
      at += piece.byteLength;
      yield piece;
    }
  }

  /** Sends what Meta does not have yet. */
  async function upload(video: MetaAdVideo, jobId: string): Promise<void> {
    const file = (await readAdMedia([video.mediaAssetId])).get(video.mediaAssetId);
    const problem = videoProblem(file);
    if (file === undefined || problem !== null) {
      throw new Unusable(problem?.message ?? 'This video was deleted.');
    }
    const { storageKey, sizeBytes } = file;
    const account = video.adAccountExternalId;
    const read: ReadRange = (start, length) => options.readRange(storageKey, start, length);

    const facts = await readMp4Facts(read, sizeBytes);
    await note(video, jobId, { ...facts });
    const limit = videoLimitProblem(facts);
    if (limit !== null) throw new Unusable(limit);

    let { metaVideoId, uploadUrl } = video;
    let offset = 0;
    let complete = false;
    if (metaVideoId !== null) {
      const id = metaVideoId;
      const there = await withMeta((token, client) => readVideoStatus(client, token, account, id));
      if (there.state === 'uploading' && uploadUrl !== null) offset = there.bytesTransferred;
      else if (there.state === 'processing' || there.state === 'ready') complete = true;
      else metaVideoId = null;
      if (offset > sizeBytes) metaVideoId = null;
    }
    if (metaVideoId === null || uploadUrl === null) {
      const started = await withMeta((token, client) => startVideoUpload(client, token, account));
      ({ videoId: metaVideoId, uploadUrl } = started);
      [offset, complete] = [0, false];
      await note(video, jobId, { metaVideoId, uploadUrl });
    }
    const target = { id: metaVideoId, uploadUrl };
    if (!complete && offset < sizeBytes) {
      let seen = now().getTime();
      const claimed = { lost: false };
      const alive = async () => {
        const at = now();
        if (at.getTime() - seen < HEARTBEAT_MS) return;
        seen = at.getTime();
        await note(video, jobId, { claimedAt: at }).catch((error: unknown) => {
          claimed.lost = error instanceof ClaimLost;
          throw error;
        });
      };
      try {
        await withMeta((token, client) =>
          sendVideoFile(client, token, account, {
            uploadUrl: target.uploadUrl,
            offset,
            sizeBytes,
            body: pieces(read, offset, sizeBytes, alive),
          }),
        );
      } catch (error) {
        // The client only says "the upload broke off".
        if (claimed.lost) throw new ClaimLost();
        throw error;
      }
    }
    if (!complete) {
      await withMeta((token, client) => finishVideoUpload(client, token, account, target.id));
    }
    await db().$transaction(async (tx) => {
      const { count } = await tx.metaAdVideo.updateMany({
        where: { id: video.id, status: 'uploading', claimedBy: jobId },
        data: {
          status: 'processing',
          uploadUrl: null,
          uploadedAt: now(),
          troubles: 0,
          claimedBy: null,
          claimedAt: null,
        },
      });
      if (count !== 1) throw new ClaimLost();
      await recordActivity(
        'ads.video_uploaded',
        { type: 'media_asset', id: video.mediaAssetId },
        null,
        { adAccountExternalId: account, sizeBytes },
        tx,
      );
    });
  }

  /** `ready` or `failed`, once; whoever waits for it is told in the same transaction. */
  async function finish(video: MetaAdVideo, reason: string | null): Promise<void> {
    await db().$transaction(async (tx) => {
      const { count } = await tx.metaAdVideo.updateMany({
        where: { id: video.id, status: { in: ['waiting', 'uploading', 'processing'] } },
        data: {
          claimedBy: null,
          claimedAt: null,
          uploadUrl: null,
          ...(reason === null
            ? { status: 'ready', readyAt: now() }
            : { status: 'failed', failureReason: reason.slice(0, 500) }),
        },
      });
      if (count !== 1) return;
      if (reason !== null) {
        await recordActivity(
          'ads.video_failed',
          { type: 'media_asset', id: video.mediaAssetId },
          null,
          { adAccountExternalId: video.adAccountExternalId },
          tx,
        );
      }
      await wakeCampaigns(tx, video);
    });
  }

  /** What is left to do; the pause before the next look, or null when it is done. */
  async function step(video: MetaAdVideo, run: AdVideoRun): Promise<number | null> {
    const { jobId } = run;
    if (video.status === 'processing' && video.metaVideoId !== null) {
      const id = video.metaVideoId;
      const { state, errorCode } = await withMeta((token, client) =>
        readVideoStatus(client, token, video.adAccountExternalId, id),
      );
      if (state === 'ready') {
        await finish(video, null);
        return null;
      }
      const uploadLost = state === 'expired' || state === 'uploading';
      if (uploadLost || (state === 'failed' && videoUploadMayWork(errorCode))) {
        // The file did not arrive as it should: once more from the start, as a trouble of Meta's.
        await db().metaAdVideo.updateMany({
          where: { id: video.id, status: 'processing' },
          data: {
            status: 'waiting',
            metaVideoId: null,
            uploadUrl: null,
            troubles: { increment: 1 },
          },
        });
        return nextTry(video.troubles);
      }
      if (state === 'failed') throw new Unusable(explainVideoError(errorCode));
      return nextLook(now().getTime() - (video.uploadedAt ?? video.startedAt).getTime());
    }
    if (sending) return 15 * SECOND;
    sending = true;
    try {
      if (!(await claim(video, jobId))) return 30 * SECOND;
      await upload(video, jobId);
      return nextLook(0);
    } finally {
      sending = false;
    }
  }

  return {
    async advance(run) {
      const { videoId, taskId, logger } = run;
      const load = () => db().metaAdVideo.findFirst({ where: { id: videoId } });
      const video = await load();
      if (video === null) return { status: 'gone', again: false };
      const again = async (afterMs: number) => {
        const { status } = (await load()) ?? video;
        const runAt = new Date(now().getTime() + afterMs);
        const repeating =
          taskId !== undefined && (await db().$transaction((tx) => repeatTask(tx, taskId, runAt)));
        return { status, again: repeating };
      };
      const failed = async (reason: string) => {
        await finish(video, reason);
        return { status: 'failed' as const, again: false };
      };
      if (video.status === 'ready' || video.status === 'failed') {
        return { status: video.status, again: false };
      }
      if (now().getTime() - video.startedAt.getTime() > AD_VIDEO_GIVE_UP_MS) {
        return failed(
          'Facebook did not finish preparing this video within a day. Choose it again to try once more.',
        );
      }
      try {
        const pause = await step(video, run);
        return pause === null ? { status: 'ready', again: false } : await again(pause);
      } catch (error) {
        if (error instanceof ClaimLost) return again(MINUTE);
        if (isOutage(error)) {
          // Meta's video stays noted: the next try goes on where this one stopped.
          await db().metaAdVideo.updateMany({
            where: { id: video.id, status: 'uploading', claimedBy: run.jobId },
            data: { status: 'waiting', claimedBy: null, claimedAt: null },
          });
          await db().metaAdVideo.updateMany({
            where: { id: video.id },
            data: { troubles: { increment: 1 } },
          });
          const seconds = error instanceof MetaApiError ? error.info.retryAfterSeconds : null;
          return again(Math.max(nextTry(video.troubles), (seconds ?? 0) * SECOND));
        }
        const reason = reasonFor(error);
        if (reason !== null) {
          const info = error instanceof MetaApiError ? error.info : null;
          logger.warn(
            { videoId, code: info?.code, subcode: info?.subcode },
            'a video cannot be used in ads',
          );
          return failed(reason);
        }
        // A fault of ours reaches the error reporter; nobody waits for it forever.
        if (!run.willRetry(error)) {
          await finish(
            video,
            'Something went wrong on our side with this video. Choose it again to try once more.',
          );
        }
        throw error;
      }
    },

    async thumbnailHash(video, thumbnailId) {
      const account = video.adAccountExternalId;
      const { metaVideoId } = video;
      const known = hashesSchema.catch({}).parse(video.thumbnailHashes)[thumbnailId];
      if (known !== undefined) return known;
      if (metaVideoId === null) return null;
      const offered = await withMeta((token, client) =>
        readVideoThumbnails(client, token, account, metaVideoId),
      );
      const picture = offered.find(({ id }) => id === thumbnailId);
      if (picture === undefined) return null;
      // Meta does not take its own file address in an ad: the picture goes to the image library.
      const { body, contentType } = await options.files
        .fetch(picture.url, { accept: 'image/jpeg,image/png' })
        .catch((error: unknown) => {
          throw new ServiceUnavailableError(undefined, { cause: error });
        });
      if (!/^image\/(?:jpeg|png)\b/.test(contentType)) throw new ServiceUnavailableError();
      const hash = await withMeta((token, client) => uploadAdImage(client, token, account, body));
      const latest = await db().metaAdVideo.findFirst({ where: { id: video.id } });
      await db().metaAdVideo.updateMany({
        where: { id: video.id },
        data: {
          thumbnailHashes: {
            ...hashesSchema.catch({}).parse(latest?.thumbnailHashes),
            [thumbnailId]: hash,
          },
        },
      });
      return hash;
    },
  };
}

/** For the API: Meta's suggested pictures, now. */
export const suggestedThumbnails = async (
  withMeta: MetaConnections['withMeta'],
  video: { adAccountExternalId: string; metaVideoId: string },
) =>
  withMeta((token, client) =>
    readVideoThumbnails(client, token, video.adAccountExternalId, video.metaVideoId),
  ).catch((error: unknown) => {
    throw metaCallError(error);
  });
