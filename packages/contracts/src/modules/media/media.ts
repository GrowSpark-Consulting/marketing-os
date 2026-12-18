/**
 * Media library contracts (Week 2 plan day 12; D20, D22).
 *
 * Owner: Developer B (`packages/contracts/src/modules/media/`).
 */
import { z } from 'zod';
import { apiListSchema, paginationQuerySchema } from '../../shared/api.js';
import {
  signedUploadSchema,
  uploadRequestSchema,
  type FileTypeRule,
} from '../../shared/storage.js';

const isoDate = z.iso.datetime({ offset: false });
const MB = 1024 * 1024;

export const MEDIA_KINDS = ['image', 'video'] as const;
export const mediaKindSchema = z.enum(MEDIA_KINDS);
export type MediaKind = z.infer<typeof mediaKindSchema>;

export const MEDIA_STATUSES = ['uploading', 'processing', 'ready', 'failed'] as const;
export const mediaStatusSchema = z.enum(MEDIA_STATUSES);
export type MediaStatus = z.infer<typeof mediaStatusSchema>;

export const MEDIA_LIMITS = Object.freeze({
  imageMaxBytes: 10 * MB,
  videoMaxBytes: 200 * MB,
  altTextMaxLength: 300,
  tagsMaxCount: 20,
  tagMaxLength: 40,
  folderNameMaxLength: 60,
});

/** Accepted media file types (Week 2 plan day 12). */
export const MEDIA_FILE_TYPES: readonly FileTypeRule[] = Object.freeze([
  {
    contentType: 'image/jpeg',
    extensions: ['.jpg', '.jpeg'],
    maxBytes: MEDIA_LIMITS.imageMaxBytes,
  },
  { contentType: 'image/png', extensions: ['.png'], maxBytes: MEDIA_LIMITS.imageMaxBytes },
  { contentType: 'image/webp', extensions: ['.webp'], maxBytes: MEDIA_LIMITS.imageMaxBytes },
  { contentType: 'image/gif', extensions: ['.gif'], maxBytes: MEDIA_LIMITS.imageMaxBytes },
  { contentType: 'video/mp4', extensions: ['.mp4'], maxBytes: MEDIA_LIMITS.videoMaxBytes },
]);

export function mediaKindForContentType(contentType: string): MediaKind {
  return contentType.startsWith('video/') ? 'video' : 'image';
}

export const mediaFolderSchema = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  createdAt: isoDate,
});
export type MediaFolder = z.infer<typeof mediaFolderSchema>;

export const mediaAssetSchema = z.strictObject({
  id: z.uuid(),
  kind: mediaKindSchema,
  status: mediaStatusSchema,
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: z.int().min(1),
  width: z.int().min(1).nullable(),
  height: z.int().min(1).nullable(),
  durationMs: z.int().min(0).nullable(),
  url: z.url().nullable(),
  thumbnailUrl: z.url().nullable(),
  altText: z.string(),
  tags: z.array(z.string()),
  folderId: z.uuid().nullable(),
  failureReason: z.string().nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type MediaAsset = z.infer<typeof mediaAssetSchema>;

const baseMediaUploadSchema = uploadRequestSchema(MEDIA_FILE_TYPES);

export const createMediaUploadRequestSchema = baseMediaUploadSchema.safeExtend({
  folderId: z.uuid().nullable().optional(),
});
export type CreateMediaUploadRequest = z.infer<typeof createMediaUploadRequestSchema>;

export const createMediaUploadResponseSchema = z.strictObject({
  media: mediaAssetSchema,
  upload: signedUploadSchema,
});
export type CreateMediaUploadResponse = z.infer<typeof createMediaUploadResponseSchema>;

export const mediaTagSchema = z.string().trim().min(1).max(MEDIA_LIMITS.tagMaxLength);

export const updateMediaRequestSchema = z
  .strictObject({
    altText: z.string().trim().max(MEDIA_LIMITS.altTextMaxLength).optional(),
    tags: z.array(mediaTagSchema).max(MEDIA_LIMITS.tagsMaxCount).optional(),
    folderId: z.uuid().nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    error: 'At least one field must be provided',
  });
export type UpdateMediaRequest = z.infer<typeof updateMediaRequestSchema>;

export const createMediaFolderRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(MEDIA_LIMITS.folderNameMaxLength),
});
export type CreateMediaFolderRequest = z.infer<typeof createMediaFolderRequestSchema>;

export const mediaListQuerySchema = paginationQuerySchema.extend({
  folderId: z.uuid().optional(),
  kind: mediaKindSchema.optional(),
  tag: z.string().trim().min(1).max(MEDIA_LIMITS.tagMaxLength).optional(),
});
export type MediaListQuery = z.infer<typeof mediaListQuerySchema>;

export const mediaListResponseSchema = apiListSchema(mediaAssetSchema);
export type MediaListResponse = z.infer<typeof mediaListResponseSchema>;

export const mediaTagsResponseSchema = z.strictObject({
  data: z.array(z.string()),
});
export type MediaTagsResponse = z.infer<typeof mediaTagsResponseSchema>;

export const mediaFoldersResponseSchema = z.strictObject({
  data: z.array(mediaFolderSchema),
});
export type MediaFoldersResponse = z.infer<typeof mediaFoldersResponseSchema>;
