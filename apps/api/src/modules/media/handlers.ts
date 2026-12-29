/**
 * Media library handlers (Week 2 plan day 12; D20, D22; contracts modules/media/media.ts).
 *
 * The activity log holds IDs, types and field names only, never a file name or a storage key
 * (docs/api/storage-conventions.md §8).
 */
import { randomUUIDv7 } from 'node:crypto';
import {
  MEDIA_FILE_TYPES,
  createMediaFolderRequestSchema,
  createMediaUploadRequestSchema,
  createMediaUploadResponseSchema,
  mediaAssetSchema,
  mediaFolderSchema,
  mediaFoldersResponseSchema,
  mediaKindForContentType,
  mediaListQuerySchema,
  mediaListResponseSchema,
  mediaTagsResponseSchema,
  updateMediaRequestSchema,
  type MediaAsset,
  type MediaFolder,
} from '@marketing-os/contracts';
import { ConflictError, NotFoundError, getContext, recordActivity } from '@marketing-os/core';
import { runSerializable } from '@marketing-os/db';
import {
  MEDIA_DELETED_FILES_KEPT_MS,
  MEDIA_STUCK_AFTER_MS,
  MEDIA_UPLOAD_EXPIRY_MS,
  enqueueInTransaction,
  mediaCleanupJob,
  mediaProcessJob,
  scheduleTask,
} from '@marketing-os/queue';
import type { Storage } from '@marketing-os/storage';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { parseInput, sendJson, sendNoContent } from '../../http.js';
import type { RouteDependencies } from '../../routes/deps.js';
import { ownStorageKey } from '../../services/storage-keys.js';

const mediaIdParamSchema = z.uuid();

interface StoredMediaRow {
  id: string;
  folderId: string | null;
  kind: 'image' | 'video';
  status: 'uploading' | 'processing' | 'ready' | 'failed';
  fileName: string;
  contentType: string;
  sizeBytes: number;
  storageKey: string;
  thumbnailKey: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  altText: string;
  tags: string[];
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function toMediaAsset(row: StoredMediaRow, storage: Storage): MediaAsset {
  const ready = row.status === 'ready';
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    fileName: row.fileName,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    durationMs: row.durationMs,
    url: ready ? storage.publicUrl(ownStorageKey(row.storageKey)) : null,
    thumbnailUrl:
      ready && row.thumbnailKey !== null
        ? storage.publicUrl(ownStorageKey(row.thumbnailKey))
        : null,
    altText: row.altText,
    tags: row.tags,
    folderId: row.folderId,
    failureReason: row.failureReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toMediaFolder(row: { id: string; name: string; createdAt: Date }): MediaFolder {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
  };
}

function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const trimmed = raw.trim();
    const key = trimmed.toLowerCase();
    if (trimmed === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function jobPayloadBase() {
  const ctx = getContext();
  return {
    businessId: ctx.requireBusinessId(),
    correlationId: ctx.correlationId,
    ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
  };
}

const entity = (id: string) => ({ type: 'media_asset', id });

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

export function createMediaUploadHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const input = parseInput(createMediaUploadRequestSchema, req.body);
    const ctx = getContext();

    if (input.folderId !== undefined && input.folderId !== null) {
      const folder = await ctx.db.mediaFolder.findFirst({
        where: { id: input.folderId },
        select: { id: true },
      });
      if (folder === null) throw new NotFoundError();
    }

    // Signed before the row is written: with storage not configured (503) nothing is left behind.
    const id = randomUUIDv7();
    const { key, upload } = await deps.storage.createUpload({
      area: 'media-incoming',
      objectId: id,
      name: 'incoming',
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      allowed: MEDIA_FILE_TYPES,
    });
    const row = await ctx.db.$transaction(async (tx) => {
      const created = await tx.mediaAsset.create({
        data: {
          id,
          businessId: ctx.requireBusinessId(),
          folderId: input.folderId ?? null,
          kind: mediaKindForContentType(input.contentType),
          status: 'uploading',
          fileName: input.fileName,
          contentType: input.contentType,
          sizeBytes: input.sizeBytes,
          storageKey: key,
          createdByUserId: ctx.userId ?? null,
        },
      });
      await scheduleTask(
        tx,
        mediaCleanupJob,
        { ...jobPayloadBase(), mediaId: id, stage: 'upload' },
        {
          runAt: new Date(deps.now().getTime() + MEDIA_UPLOAD_EXPIRY_MS),
          module: 'media',
          title: 'Remove an unfinished media upload',
        },
      );
      await recordActivity(
        'media.upload_created',
        entity(id),
        null,
        { contentType: input.contentType, sizeBytes: input.sizeBytes },
        tx,
      );
      return created;
    });
    const result = { media: toMediaAsset(row, deps.storage), upload };

    sendJson(res, createMediaUploadResponseSchema, result, 201);
  };
}

function alreadyCompleted(): ConflictError {
  return new ConflictError('This upload has already been completed.', {
    details: { reason: 'upload_already_completed' },
  });
}

export function completeMediaUploadHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const mediaId = parseInput(mediaIdParamSchema, req.params.mediaId);
    const ctx = getContext();

    const existing = await ctx.db.mediaAsset.findFirst({
      where: { id: mediaId, deletedAt: null },
    });
    if (existing === null) throw new NotFoundError();
    if (existing.status !== 'uploading') {
      throw alreadyCompleted();
    }

    const objectInfo = await deps.storage.confirmUpload(
      ownStorageKey(existing.storageKey),
      existing.sizeBytes,
    );
    if (objectInfo === null) {
      throw new ConflictError('The uploaded file was not found or its size does not match.', {
        details: { reason: 'upload_not_found' },
      });
    }

    const updated = await runSerializable(ctx.db, async (tx) => {
      // Only while still uploading: a second complete at the same moment, or the clean-up, loses.
      const started = await tx.mediaAsset.updateMany({
        where: { id: existing.id, status: 'uploading', deletedAt: null },
        data: { status: 'processing' },
      });
      if (started.count === 0) throw alreadyCompleted();
      await enqueueInTransaction(tx, mediaProcessJob, {
        ...jobPayloadBase(),
        mediaId: existing.id,
      });
      // If the worker crashes twice, the queue gives up without telling anyone. Hidden: nobody may cancel it
      // or run it early, on an item that is really being processed.
      await scheduleTask(
        tx,
        mediaCleanupJob,
        { ...jobPayloadBase(), mediaId: existing.id, stage: 'stuck' },
        {
          runAt: new Date(deps.now().getTime() + MEDIA_STUCK_AFTER_MS),
          module: 'media',
          title: 'Check that a media item was processed',
          hidden: true,
        },
      );
      await recordActivity(
        'media.upload_completed',
        entity(existing.id),
        null,
        { kind: existing.kind, contentType: existing.contentType, sizeBytes: existing.sizeBytes },
        tx,
      );
      return tx.mediaAsset.findFirstOrThrow({ where: { id: existing.id } });
    });

    sendJson(res, mediaAssetSchema, toMediaAsset(updated, deps.storage));
  };
}

export function listMediaHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const query = parseInput(mediaListQuerySchema, req.query);
    const rows = await getContext().db.mediaAsset.findMany({
      where: {
        deletedAt: null,
        status: { not: 'uploading' },
        ...(query.folderId === undefined ? {} : { folderId: query.folderId }),
        ...(query.kind === undefined ? {} : { kind: query.kind }),
        ...(query.tag === undefined ? {} : { tags: { has: query.tag } }),
        ...(query.cursor === undefined ? {} : { id: { lt: query.cursor } }),
      },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    });

    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const nextCursor = hasMore ? (page.at(-1)?.id ?? null) : null;

    sendJson(res, mediaListResponseSchema, {
      data: page.map((row) => toMediaAsset(row, deps.storage)),
      nextCursor,
    });
  };
}

export function getMediaHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const mediaId = parseInput(mediaIdParamSchema, req.params.mediaId);
    const row = await getContext().db.mediaAsset.findFirst({
      where: { id: mediaId, deletedAt: null },
    });
    if (row === null) throw new NotFoundError();
    sendJson(res, mediaAssetSchema, toMediaAsset(row, deps.storage));
  };
}

export function updateMediaHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const mediaId = parseInput(mediaIdParamSchema, req.params.mediaId);
    const input = parseInput(updateMediaRequestSchema, req.body);
    const ctx = getContext();

    const existing = await ctx.db.mediaAsset.findFirst({
      where: { id: mediaId, deletedAt: null },
    });
    if (existing === null) throw new NotFoundError();

    if (input.folderId !== undefined && input.folderId !== null) {
      const folder = await ctx.db.mediaFolder.findFirst({
        where: { id: input.folderId },
        select: { id: true },
      });
      if (folder === null) throw new NotFoundError();
    }

    const updated = await runSerializable(ctx.db, async (tx) => {
      const row = await tx.mediaAsset.update({
        where: { id: mediaId },
        data: {
          ...(input.altText === undefined ? {} : { altText: input.altText }),
          ...(input.tags === undefined ? {} : { tags: normalizeTags(input.tags) }),
          ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
        },
      });
      await recordActivity(
        'media.updated',
        entity(mediaId),
        null,
        { fields: Object.keys(input) },
        tx,
      );
      return row;
    });

    sendJson(res, mediaAssetSchema, toMediaAsset(updated, deps.storage));
  };
}

export function deleteMediaHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const mediaId = parseInput(mediaIdParamSchema, req.params.mediaId);
    const ctx = getContext();

    const existing = await ctx.db.mediaAsset.findFirst({
      where: { id: mediaId, deletedAt: null },
    });
    if (existing === null) throw new NotFoundError();

    await runSerializable(ctx.db, async (tx) => {
      const deletedAt = deps.now();
      const deleted = await tx.mediaAsset.updateMany({
        where: { id: mediaId, deletedAt: null },
        data: { deletedAt },
      });
      if (deleted.count === 0) throw new NotFoundError();
      await scheduleTask(
        tx,
        mediaCleanupJob,
        { ...jobPayloadBase(), mediaId, stage: 'files' },
        {
          runAt: new Date(deletedAt.getTime() + MEDIA_DELETED_FILES_KEPT_MS),
          module: 'media',
          title: 'Remove the files of a deleted media item',
        },
      );
      await recordActivity('media.deleted', entity(mediaId), null, { kind: existing.kind }, tx);
    });

    sendNoContent(res);
  };
}

export const listMediaTagsHandler: RequestHandler = async (_req, res) => {
  const rows = await getContext().db.mediaAsset.findMany({
    where: { deletedAt: null, status: { not: 'uploading' } },
    select: { tags: true },
  });
  const unique = new Set<string>();
  for (const row of rows) {
    for (const tag of row.tags) unique.add(tag);
  }
  const data = [...unique].sort((a, b) => a.localeCompare(b));
  sendJson(res, mediaTagsResponseSchema, { data });
};

export const listMediaFoldersHandler: RequestHandler = async (_req, res) => {
  const rows = await getContext().db.mediaFolder.findMany({
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, createdAt: true },
  });
  sendJson(res, mediaFoldersResponseSchema, { data: rows.map(toMediaFolder) });
};

export const createMediaFolderHandler: RequestHandler = async (req, res) => {
  const input = parseInput(createMediaFolderRequestSchema, req.body);
  const nameKey = input.name.trim().toLowerCase();
  const ctx = getContext();

  try {
    const created = await runSerializable(ctx.db, async (tx) => {
      const folder = await tx.mediaFolder.create({
        data: {
          businessId: ctx.requireBusinessId(),
          name: input.name,
          nameKey,
        },
        select: { id: true, name: true, createdAt: true },
      });
      await recordActivity(
        'media.folder_created',
        { type: 'media_folder', id: folder.id },
        null,
        { name: folder.name },
        tx,
      );
      return folder;
    });
    sendJson(res, mediaFolderSchema, toMediaFolder(created), 201);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('A folder with this name already exists.', {
        details: { reason: 'folder_exists' },
      });
    }
    throw error;
  }
};
