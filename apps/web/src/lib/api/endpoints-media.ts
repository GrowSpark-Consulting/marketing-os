/**
 * Media library routes (contracts modules/media/media.ts; D20, D22).
 */
import {
  createMediaUploadResponseSchema,
  mediaAssetSchema,
  mediaFolderSchema,
  mediaFoldersResponseSchema,
  mediaListResponseSchema,
  mediaTagsResponseSchema,
  type CreateMediaFolderRequest,
  type MediaAsset,
  type MediaFolder,
  type MediaKind,
  type UpdateMediaRequest,
  type createMediaUploadRequestSchema,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken, type InputOf } from './client';

export type CreateMediaUploadBody = InputOf<typeof createMediaUploadRequestSchema>;

export type MediaListParams = {
  cursor?: string | undefined;
  limit?: number | undefined;
  folderId?: string | undefined;
  kind?: MediaKind | undefined;
  tag?: string | undefined;
};

const mediaBase = (businessId: string) => `/businesses/${encodeURIComponent(businessId)}/media`;

export function createMediaEndpoints(getToken: GetToken) {
  const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

  return {
    createUpload: (
      businessId: string,
      body: CreateMediaUploadBody,
      idempotencyKey: string,
      signal?: AbortSignal,
    ) =>
      apiRequest(getToken, {
        path: `${mediaBase(businessId)}/uploads`,
        method: 'POST',
        body,
        idempotencyKey,
        schema: createMediaUploadResponseSchema,
        ...withSignal(signal),
      }),

    completeUpload: (
      businessId: string,
      mediaId: string,
      signal?: AbortSignal,
    ): Promise<MediaAsset> =>
      apiRequest(getToken, {
        path: `${mediaBase(businessId)}/${encodeURIComponent(mediaId)}/complete`,
        method: 'POST',
        schema: mediaAssetSchema,
        ...withSignal(signal),
      }),

    list: (businessId: string, query: MediaListParams = {}, signal?: AbortSignal) =>
      apiRequest(getToken, {
        path: mediaBase(businessId),
        method: 'GET',
        query,
        schema: mediaListResponseSchema,
        ...withSignal(signal),
      }),

    get: (businessId: string, mediaId: string, signal?: AbortSignal): Promise<MediaAsset> =>
      apiRequest(getToken, {
        path: `${mediaBase(businessId)}/${encodeURIComponent(mediaId)}`,
        method: 'GET',
        schema: mediaAssetSchema,
        ...withSignal(signal),
      }),

    update: (
      businessId: string,
      mediaId: string,
      body: UpdateMediaRequest,
      signal?: AbortSignal,
    ): Promise<MediaAsset> =>
      apiRequest(getToken, {
        path: `${mediaBase(businessId)}/${encodeURIComponent(mediaId)}`,
        method: 'PATCH',
        body,
        schema: mediaAssetSchema,
        ...withSignal(signal),
      }),

    remove: (businessId: string, mediaId: string, signal?: AbortSignal): Promise<void> =>
      apiRequest(getToken, {
        path: `${mediaBase(businessId)}/${encodeURIComponent(mediaId)}`,
        method: 'DELETE',
        schema: undefined,
        ...withSignal(signal),
      }),

    listTags: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        path: `${mediaBase(businessId)}/tags`,
        method: 'GET',
        schema: mediaTagsResponseSchema,
        ...withSignal(signal),
      }),

    listFolders: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        path: `${mediaBase(businessId)}/folders`,
        method: 'GET',
        schema: mediaFoldersResponseSchema,
        ...withSignal(signal),
      }),

    createFolder: (
      businessId: string,
      body: CreateMediaFolderRequest,
      signal?: AbortSignal,
    ): Promise<MediaFolder> =>
      apiRequest(getToken, {
        path: `${mediaBase(businessId)}/folders`,
        method: 'POST',
        body,
        schema: mediaFolderSchema,
        ...withSignal(signal),
      }),
  };
}
