/**
 * Videos in an ad account (day 22; D32). Marketing API v27.0, "Upload a video for ads", the video and the
 * video thumbnails references, read in Meta's docs on 28 Dec 2026:
 *
 *   POST act_{id}/video_ads  upload_phase=start            → { video_id, upload_url }
 *   POST {upload_url}        the bytes, headers offset and file_size → { success }
 *   POST act_{id}/video_ads  upload_phase=finish, video_id → { success }
 *   GET  {video_id}?fields=status                          → the phases, and `bytes_transferred` to go on from
 *   GET  {video_id}/thumbnails                             → the pictures Meta suggests
 *
 * The token goes to the upload address in a header, so that address must be Meta's own.
 */
import { z } from 'zod';
import type { MetaClient } from './client.js';
import { MetaApiError, type MetaErrorInfo } from './errors.js';

const UPLOAD_HOST = 'rupload.facebook.com';

const idString = z
  .union([z.string(), z.number().int()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,32}$/));
const NOTHING_KNOWN: MetaErrorInfo = {
  kind: 'unavailable',
  httpStatus: 200,
  code: null,
  subcode: null,
  fbtraceId: null,
  tokenProblem: null,
  retryAfterSeconds: null,
};
/** An answer that is not what the docs say: tried again later, as an outage would be. */
const unclear = () => new MetaApiError(NOTHING_KNOWN);

export function isMetaUploadUrl(text: string): boolean {
  if (!URL.canParse(text)) return false;
  const url = new URL(text);
  return (
    url.protocol === 'https:' &&
    url.hostname === UPLOAD_HOST &&
    url.port === '' &&
    url.username === '' &&
    url.password === ''
  );
}

export interface VideoUpload {
  videoId: string;
  uploadUrl: string;
}

export async function startVideoUpload(
  client: Pick<MetaClient, 'post'>,
  token: string,
  adAccountId: string,
): Promise<VideoUpload> {
  const body = await client.post(token, `act_${adAccountId}/video_ads`, { upload_phase: 'start' });
  const parsed = z.object({ video_id: idString, upload_url: z.string().max(2000) }).safeParse(body);
  if (!parsed.success || !isMetaUploadUrl(parsed.data.upload_url)) throw unclear();
  return { videoId: parsed.data.video_id, uploadUrl: parsed.data.upload_url };
}

/** Everything from `offset` on. `body` is read only as fast as Meta takes it. */
export async function sendVideoFile(
  client: Pick<MetaClient, 'sendFile'>,
  token: string,
  adAccountId: string,
  input: {
    uploadUrl: string;
    offset: number;
    sizeBytes: number;
    body: AsyncIterable<Uint8Array>;
  },
): Promise<void> {
  if (!isMetaUploadUrl(input.uploadUrl)) throw unclear();
  const body = await client.sendFile(token, input.uploadUrl, { ...input, adAccountId });
  if (!z.object({ success: z.literal(true) }).safeParse(body).success) throw unclear();
}

export async function finishVideoUpload(
  client: Pick<MetaClient, 'post'>,
  token: string,
  adAccountId: string,
  videoId: string,
): Promise<void> {
  const body = await client.post(token, `act_${adAccountId}/video_ads`, {
    upload_phase: 'finish',
    video_id: videoId,
  });
  if (!z.object({ success: z.literal(true) }).safeParse(body).success) throw unclear();
}

const problem = z.object({ code: z.number().int().optional().catch(undefined) });
const phase = z
  .object({
    status: z.string().optional(),
    bytes_transferred: z.coerce.number().int().nonnegative().optional().catch(undefined),
    error: problem.optional().catch(undefined),
    errors: z.array(problem).optional().catch(undefined),
  })
  .optional();
const statusSchema = z.object({
  status: z.object({
    video_status: z.string().optional(),
    uploading_phase: phase,
    processing_phase: phase,
    publishing_phase: phase,
  }),
});

export interface VideoStatus {
  /** `expired`: the upload was not finished in time and has to start again. */
  state: 'uploading' | 'processing' | 'ready' | 'failed' | 'expired';
  bytesTransferred: number;
  /** Meta's number for a failure. */
  errorCode: number | null;
}

export async function readVideoStatus(
  client: Pick<MetaClient, 'get'>,
  token: string,
  adAccountId: string,
  videoId: string,
): Promise<VideoStatus> {
  const body = await client.get(token, videoId, { fields: 'status' }, { adAccountId });
  const parsed = statusSchema.safeParse(body);
  if (!parsed.success) throw unclear();
  const { status } = parsed.data;
  const phases = [status.uploading_phase, status.processing_phase, status.publishing_phase];
  const bytesTransferred = status.uploading_phase?.bytes_transferred ?? 0;
  const failed = phases.find((p) => p?.status === 'error');
  const errorCode = failed?.error?.code ?? failed?.errors?.[0]?.code ?? null;
  const answer = (state: VideoStatus['state']): VideoStatus => ({
    state,
    bytesTransferred,
    errorCode,
  });
  if (status.video_status === 'ready') return answer('ready');
  if (status.video_status === 'expired') return answer('expired');
  if (status.video_status === 'error' || failed !== undefined) return answer('failed');
  const uploaded =
    status.uploading_phase === undefined || status.uploading_phase.status === 'complete';
  return answer(uploaded ? 'processing' : 'uploading');
}

export interface VideoThumbnail {
  id: string;
  url: string;
  width: number | null;
  height: number | null;
  preferred: boolean;
}

const MOST_THUMBNAILS = 20;
/** Meta's file servers. */
const isMetaFileUrl = (text: string) => {
  if (!URL.canParse(text)) return false;
  const { protocol, hostname, port } = new URL(text);
  return (
    protocol === 'https:' && port === '' && /(?:^|\.)(?:fbcdn\.net|facebook\.com)$/.test(hostname)
  );
};
const side = z.number().int().positive().nullable().catch(null);
const thumbnailSchema = z.object({
  id: idString,
  uri: z.string().refine(isMetaFileUrl),
  width: side,
  height: side,
  is_preferred: z.boolean().catch(false),
});

/** The pictures Meta suggests, its preferred one first. The addresses expire. */
export async function readVideoThumbnails(
  client: Pick<MetaClient, 'get'>,
  token: string,
  adAccountId: string,
  videoId: string,
): Promise<VideoThumbnail[]> {
  const body = await client.get(
    token,
    `${videoId}/thumbnails`,
    { fields: 'id,uri,width,height,is_preferred', limit: MOST_THUMBNAILS },
    { adAccountId },
  );
  const list = z.object({ data: z.array(z.unknown()) }).safeParse(body);
  if (!list.success) throw unclear();
  return list.data.data
    .flatMap((item): VideoThumbnail[] => {
      const parsed = thumbnailSchema.safeParse(item);
      if (!parsed.success) return [];
      const { uri: url, is_preferred: preferred, ...rest } = parsed.data;
      return [{ ...rest, url, preferred }];
    })
    .sort((a, b) => Number(b.preferred) - Number(a.preferred))
    .slice(0, MOST_THUMBNAILS);
}

// ---- Why Meta could not use a video -----------------------------------------------------------------------

/** The upload itself went wrong: a new one may work. */
const UPLOAD_AGAIN = new Set([1363019, 1363021, 1363030, 1363033, 1363037, 1363041]);
export const videoUploadMayWork = (code: number | null) => code !== null && UPLOAD_AGAIN.has(code);

const REASONS: ReadonlyMap<number, string> = new Map([
  [1363022, 'Facebook says the file is too small to be a video.'],
  [1363023, 'Facebook says the file is too big.'],
  [1363024, 'Facebook cannot read this kind of video. Export it again as MP4 (H.264).'],
  [1363025, 'Facebook says the video is shorter than 1 second.'],
  [1363026, 'Facebook says the video is longer than 40 minutes.'],
  [352, 'Facebook cannot read this kind of video. Export it again as MP4 (H.264).'],
  [382, 'Facebook says the file is too small to be a video.'],
]);
/** In our words; Meta's own text is never shown. */
export const explainVideoError = (code: number | null): string =>
  (code === null ? undefined : REASONS.get(code)) ??
  'Facebook could not use this video. Export it again as MP4 (H.264), or choose another one.';
