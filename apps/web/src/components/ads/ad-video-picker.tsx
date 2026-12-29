'use client';

import { AD_STEP_LIMITS, type MediaAsset } from '@marketing-os/contracts';
import { useEffect, useState } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { PageError, PageLoading } from '@/components/business/page-states';
import { MP4_FORMAT, MediaUpload } from '@/components/media';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ImageIcon } from '@/components/ui/icons';
import { Modal } from '@/components/ui/modal';
import { createMediaEndpoints } from '@/lib/api/endpoints-media';
import { describeError } from '@/lib/api/errors';
import { useEndpoints, usePagedList } from '@/lib/api/hooks';
import { uploadMediaFile } from '@/lib/api/media-upload';
import { formatFileSize } from '@/lib/format';

const { minDurationMs, maxDurationMs, minWidthPx, contentTypes } = AD_STEP_LIMITS.video;
/** Length and shape are read by the server when it sends the video, so they are said before. */
const RULES = `MP4 videos of ${String(minDurationMs / 1000)} second to ${String(maxDurationMs / 60_000)} minutes, at least ${String(minWidthPx)} pixels wide, in any shape from 9:16 (tall) to 16:9 (wide).`;
const TYPES: readonly string[] = contentTypes;
const FORMATS = [MP4_FORMAT];
const PAGE_SIZE = 40;
/** While the worker checks an uploaded video. */
const PREPARING_POLL_MS = 3_000;

export type AdVideoPickerProps = {
  businessId: string;
  locale: string;
  open: boolean;
  onClose: () => void;
  onPick: (asset: MediaAsset) => void;
};

/** Chooses the video of the ad from the media library, or uploads one into it. */
export function AdVideoPicker({ open, onClose, ...props }: AdVideoPickerProps) {
  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      size="lg"
      title="Choose a video"
      description={RULES}
    >
      <PickerBody onClose={onClose} {...props} />
    </Modal>
  );
}

function PickerBody({ businessId, locale, onClose, onPick }: Omit<AdVideoPickerProps, 'open'>) {
  const api = useEndpoints(createMediaEndpoints);
  const more = usePendingAction();
  const list = usePagedList(`ad-videos:${businessId}`, (cursor, signal) =>
    api.list(
      businessId,
      { kind: 'video', limit: PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) },
      signal,
    ),
  );
  /** Uploaded here, the newest first. */
  const [uploaded, setUploaded] = useState<readonly MediaAsset[]>([]);
  /** What became of the videos that were being prepared. */
  const [newer, setNewer] = useState<ReadonlyMap<string, MediaAsset>>(new Map());
  const [polls, setPolls] = useState(0);

  const { state } = list;
  const listed = state.status === 'success' ? state.data : [];
  const videos = [
    ...uploaded.filter(({ id }) => !listed.some((asset) => asset.id === id)),
    ...listed,
  ]
    .map((asset) => newer.get(asset.id) ?? asset)
    .filter(({ status, contentType }) => status !== 'uploading' && TYPES.includes(contentType));
  const preparing = videos
    .filter(({ status }) => status === 'processing')
    .map(({ id }) => id)
    .join(',');

  // Only those videos are read again, so the pages already loaded stay.
  useEffect(() => {
    if (preparing === '') return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      const reads = preparing.split(',').map((id) => api.get(businessId, id, signal));
      void Promise.allSettled(reads).then((results) => {
        if (signal.aborted) return;
        const found = results.flatMap((result) =>
          // One that could not be read is tried again at the next turn.
          result.status === 'fulfilled' ? [[result.value.id, result.value] as const] : [],
        );
        setNewer((current) => new Map([...current, ...found]));
        setPolls((count) => count + 1);
      });
    }, PREPARING_POLL_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, businessId, preparing, polls]);

  return (
    <div className="flex flex-col gap-4">
      <MediaUpload
        formats={FORMATS}
        locale={locale}
        onUpload={async (file, progress) => {
          const asset = await uploadMediaFile(api, businessId, file, {
            folderId: null,
            ...progress,
          });
          setUploaded((current) => [asset, ...current]);
        }}
      />
      {state.status === 'loading' ? (
        <PageLoading label="Loading your videos…" />
      ) : state.status === 'error' ? (
        <PageError message={describeError(state.error)} onRetry={list.reload} />
      ) : videos.length === 0 ? (
        <EmptyState
          icon={<ImageIcon />}
          title="No videos to choose from"
          description="Upload an MP4 video here. It is kept in your Media Library."
        />
      ) : (
        <ul aria-label="Videos" className="flex flex-col gap-1">
          {videos.map((asset) => (
            <li key={asset.id}>
              <VideoRow asset={asset} locale={locale} onPick={onPick} />
            </li>
          ))}
        </ul>
      )}
      {more.error !== null && (
        <p role="alert" className="text-body text-danger-fg">
          {more.error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {list.hasMore && (
          <Button
            className="mr-auto"
            disabled={list.loadingMore}
            onClick={() => void more.run(list.loadMore)}
          >
            {list.loadingMore ? 'Loading…' : 'Show more'}
          </Button>
        )}
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
}

/** A ready video can be chosen; the others say why not. */
function VideoRow({
  asset,
  locale,
  onPick,
}: {
  asset: MediaAsset;
  locale: string;
  onPick: (asset: MediaAsset) => void;
}) {
  const { fileName, sizeBytes, status, failureReason } = asset;
  const name = <span className="block truncate text-body text-fg">{fileName}</span>;
  if (status !== 'ready') {
    return (
      <div className="rounded-md bg-surface-subtle px-3 py-2">
        {name}
        {status === 'failed' ? (
          <span className="block text-caption text-danger-fg">
            {failureReason ?? 'This file could not be prepared.'}
          </span>
        ) : (
          <span role="status" className="block text-caption text-fg-subtle">
            Being prepared…
          </span>
        )}
      </div>
    );
  }
  return (
    <button
      type="button"
      aria-label={fileName}
      className="block w-full rounded-md border border-stroke px-3 py-2 text-start hover:border-stroke-hover"
      onClick={() => {
        onPick(asset);
      }}
    >
      {name}
      <span className="block text-caption text-fg-subtle">{formatFileSize(sizeBytes, locale)}</span>
    </button>
  );
}
