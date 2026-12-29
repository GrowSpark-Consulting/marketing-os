import { MEDIA_FILE_TYPES, type MediaAsset } from '@marketing-os/contracts';
import { declaredContentType } from '@/lib/file-types';
import type { createMediaEndpoints } from './endpoints-media';
import { newIdempotencyKey } from './hooks';
import { putSignedUpload } from './upload';

/**
 * One file into the media library (D20, D22): asks for a signed address, sends the file straight to
 * storage and reports it. The browser streams the file from disk, so a large video is never copied
 * into memory here.
 */
export async function uploadMediaFile(
  api: Pick<ReturnType<typeof createMediaEndpoints>, 'createUpload' | 'completeUpload'>,
  businessId: string,
  file: File,
  {
    folderId,
    onProgress,
    signal,
  }: { folderId: string | null; onProgress: (fraction: number) => void; signal: AbortSignal },
): Promise<MediaAsset> {
  const contentType = declaredContentType(file, MEDIA_FILE_TYPES);
  // The picker refuses these already (checkMediaFile).
  if (contentType === null) throw new Error('Unsupported file type');
  const { media, upload } = await api.createUpload(
    businessId,
    { fileName: file.name, contentType, sizeBytes: file.size, folderId },
    newIdempotencyKey(),
    signal,
  );
  await putSignedUpload(upload, file, { onProgress, signal });
  return api.completeUpload(businessId, media.id, signal);
}
