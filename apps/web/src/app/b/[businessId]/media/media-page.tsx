'use client';

import { useAuth } from '@clerk/nextjs';
import {
  MEDIA_FILE_TYPES,
  MEDIA_LIMITS,
  hasPermission,
  type MediaAsset as ContractMediaAsset,
  type MediaFolder as ContractMediaFolder,
} from '@marketing-os/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { UploadProgress } from '@/components/brain/brochure-upload';
import { useBusiness } from '@/components/business/business-context';
import { PageHeader } from '@/components/ui/page-header';
import {
  ALL_MEDIA,
  MediaLibrary,
  type MediaAsset,
  type MediaEdit,
  type MediaFilters,
  type MediaFolder,
  type MediaFormat,
  type MediaListState,
} from '@/components/media';
import { createMediaEndpoints } from '@/lib/api/endpoints-media';
import { describeError } from '@/lib/api/errors';
import { newIdempotencyKey } from '@/lib/api/hooks';
import { putSignedUpload } from '@/lib/api/upload';
import { declaredContentType } from '@/lib/file-types';

const PAGE_SIZE = 20;
/** The API's largest page. */
const MAX_PAGE_SIZE = 100;
const PROCESSING_POLL_MS = 2_000;

const MEDIA_FORMATS: readonly MediaFormat[] = [
  {
    label: 'JPEG',
    extension: '.jpg',
    mimeType: 'image/jpeg',
    kind: 'image',
    maxBytes: MEDIA_LIMITS.imageMaxBytes,
  },
  {
    label: 'JPEG',
    extension: '.jpeg',
    mimeType: 'image/jpeg',
    kind: 'image',
    maxBytes: MEDIA_LIMITS.imageMaxBytes,
  },
  {
    label: 'PNG',
    extension: '.png',
    mimeType: 'image/png',
    kind: 'image',
    maxBytes: MEDIA_LIMITS.imageMaxBytes,
  },
  {
    label: 'WebP',
    extension: '.webp',
    mimeType: 'image/webp',
    kind: 'image',
    maxBytes: MEDIA_LIMITS.imageMaxBytes,
  },
  {
    label: 'GIF',
    extension: '.gif',
    mimeType: 'image/gif',
    kind: 'image',
    maxBytes: MEDIA_LIMITS.imageMaxBytes,
  },
  {
    label: 'MP4',
    extension: '.mp4',
    mimeType: 'video/mp4',
    kind: 'video',
    maxBytes: MEDIA_LIMITS.videoMaxBytes,
  },
];

function toViewAsset(item: ContractMediaAsset): MediaAsset | null {
  if (item.status === 'uploading') return null;
  return {
    id: item.id,
    kind: item.kind,
    fileName: item.fileName,
    sizeBytes: item.sizeBytes,
    width: item.width,
    height: item.height,
    status: item.status,
    failureReason: item.failureReason,
    thumbnailUrl: item.thumbnailUrl,
    url: item.url,
    altText: item.altText,
    tags: item.tags,
    folderId: item.folderId,
    createdAt: item.createdAt,
  };
}

function toViewAssets(items: readonly ContractMediaAsset[]): MediaAsset[] {
  return items.map(toViewAsset).filter((item): item is MediaAsset => item !== null);
}

function toQuery(filters: MediaFilters) {
  return {
    ...(filters.folderId ? { folderId: filters.folderId } : {}),
    ...(filters.kind !== 'all' ? { kind: filters.kind } : {}),
    ...(filters.tag ? { tag: filters.tag } : {}),
  };
}

/** Whether the server's list for these filters would hold the item. */
function matches(item: MediaAsset, filters: MediaFilters): boolean {
  return (
    (filters.folderId === null || item.folderId === filters.folderId) &&
    (filters.kind === 'all' || item.kind === filters.kind) &&
    (filters.tag === null || item.tags.includes(filters.tag))
  );
}

function toViewFolder(folder: ContractMediaFolder): MediaFolder {
  return { id: folder.id, name: folder.name };
}

export function MediaPage() {
  const { getToken } = useAuth();
  const api = useMemo(() => createMediaEndpoints(() => getToken()), [getToken]);
  const { business } = useBusiness();
  const businessId = business.id;

  const canEdit = hasPermission(business.role, 'drafts.write');
  const canDelete = hasPermission(business.role, 'media.delete');

  const [filters, setFilters] = useState<MediaFilters>(ALL_MEDIA);
  const [state, setState] = useState<MediaListState>({ status: 'loading' });
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [folders, setFolders] = useState<MediaFolder[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [reloadTick, setReloadTick] = useState(0);
  const [pollTick, setPollTick] = useState(0);
  // An upload can outlast a filter change: it is shown only if it fits the filters chosen by then.
  const currentFilters = useRef(filters);
  useEffect(() => {
    currentFilters.current = filters;
  }, [filters]);

  const loadMeta = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [folderRes, tagRes] = await Promise.all([
          api.listFolders(businessId, signal),
          api.listTags(businessId, signal),
        ]);
        if (signal?.aborted) return;
        setFolders(folderRes.data.map(toViewFolder));
        setTags(tagRes.data);
      } catch {
        // Non-blocking: filters still work with what is already loaded.
      }
    },
    [api, businessId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setState({ status: 'loading' });
      try {
        const res = await api.list(
          businessId,
          { limit: PAGE_SIZE, ...toQuery(filters) },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setNextCursor(res.nextCursor);
        setState({
          status: 'ready',
          assets: toViewAssets(res.data),
          hasMore: res.nextCursor !== null,
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          message: describeError(error),
          onRetry: () => {
            setReloadTick((n) => n + 1);
          },
        });
      }
    })();
    return () => {
      controller.abort();
    };
  }, [api, businessId, filters, reloadTick]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      await loadMeta(controller.signal);
    })();
    return () => {
      controller.abort();
    };
  }, [loadMeta]);

  const loadedCount = state.status === 'ready' ? state.assets.length : 0;
  const hasProcessing =
    state.status === 'ready' && state.assets.some((item) => item.status === 'processing');

  // While the worker prepares files: the same items are read again and updated in place, so the grid
  // never blinks and pages already loaded stay. A failed read is tried again at the next tick.
  useEffect(() => {
    if (!hasProcessing) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api
        .list(
          businessId,
          { limit: Math.min(MAX_PAGE_SIZE, Math.max(PAGE_SIZE, loadedCount)), ...toQuery(filters) },
          controller.signal,
        )
        .then((res) => {
          if (controller.signal.aborted) return;
          const latest = new Map(toViewAssets(res.data).map((item) => [item.id, item]));
          setState((prev) =>
            prev.status === 'ready'
              ? { ...prev, assets: prev.assets.map((item) => latest.get(item.id) ?? item) }
              : prev,
          );
        })
        .catch(() => undefined)
        .finally(() => {
          if (!controller.signal.aborted) setPollTick((n) => n + 1);
        });
    }, PROCESSING_POLL_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, businessId, filters, hasProcessing, loadedCount, pollTick]);

  const handleLoadMore = useCallback(async () => {
    if (state.status !== 'ready' || nextCursor === null) return;
    const res = await api.list(businessId, {
      cursor: nextCursor,
      limit: PAGE_SIZE,
      ...toQuery(filters),
    });
    const more = toViewAssets(res.data);
    setNextCursor(res.nextCursor);
    setState((prev) =>
      prev.status === 'ready'
        ? { status: 'ready', assets: [...prev.assets, ...more], hasMore: res.nextCursor !== null }
        : prev,
    );
  }, [api, businessId, filters, nextCursor, state.status]);

  const handleUpload = useCallback(
    async (file: File, progress: UploadProgress) => {
      const contentType = declaredContentType(file, MEDIA_FILE_TYPES);
      // The picker refuses these already (checkMediaFile).
      if (contentType === null) throw new Error('Unsupported file type');
      const { media, upload } = await api.createUpload(
        businessId,
        {
          fileName: file.name,
          contentType,
          sizeBytes: file.size,
          folderId: filters.folderId,
        },
        newIdempotencyKey(),
        progress.signal,
      );
      await putSignedUpload(upload, file, {
        onProgress: progress.onProgress,
        signal: progress.signal,
      });
      const completed = await api.completeUpload(businessId, media.id, progress.signal);
      const view = toViewAsset(completed);
      if (view !== null && matches(view, currentFilters.current)) {
        // A list still loading, or that failed, is not replaced by one item.
        setState((prev) =>
          prev.status === 'ready'
            ? { ...prev, assets: [view, ...prev.assets.filter((item) => item.id !== view.id)] }
            : prev,
        );
      }
    },
    [api, businessId, filters.folderId],
  );

  const handleSave = useCallback(
    async (id: string, edit: MediaEdit) => {
      const updated = await api.update(businessId, id, {
        altText: edit.altText,
        tags: [...edit.tags],
        folderId: edit.folderId,
      });
      const view = toViewAsset(updated);
      if (view !== null) {
        setState((prev) =>
          prev.status === 'ready'
            ? { ...prev, assets: prev.assets.map((item) => (item.id === id ? view : item)) }
            : prev,
        );
      }
      void loadMeta();
    },
    [api, businessId, loadMeta],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      await api.remove(businessId, id);
      setState((prev) =>
        prev.status === 'ready'
          ? { ...prev, assets: prev.assets.filter((item) => item.id !== id) }
          : prev,
      );
      void loadMeta();
    },
    [api, businessId, loadMeta],
  );

  const handleCreateFolder = useCallback(
    async (name: string) => {
      const created = await api.createFolder(businessId, { name });
      setFolders((prev) =>
        [...prev, toViewFolder(created)].sort((a, b) => a.name.localeCompare(b.name)),
      );
    },
    [api, businessId],
  );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Media Library" />
      <MediaLibrary
        state={state}
        folders={folders}
        tags={tags}
        filters={filters}
        onFiltersChange={setFilters}
        onLoadMore={handleLoadMore}
        formats={MEDIA_FORMATS}
        business={{ locale: business.locale, timezone: business.timezone }}
        onUpload={handleUpload}
        onSave={handleSave}
        onDelete={handleDelete}
        onCreateFolder={canEdit ? handleCreateFolder : undefined}
        canEdit={canEdit}
        canDelete={canDelete}
      />
    </div>
  );
}
