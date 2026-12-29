'use client';

import { AD_STEP_LIMITS, type MediaAsset } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { PageError, PageLoading } from '@/components/business/page-states';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ImageIcon } from '@/components/ui/icons';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { cx } from '@/lib/cx';
import { createMediaEndpoints } from '@/lib/api/endpoints-media';
import { describeError, isNotFound } from '@/lib/api/errors';
import { useApiData, useEndpoints, usePagedList } from '@/lib/api/hooks';

/** `missing`: deleted from the library. `unknown`: it could not be read just now. */
export type AdMedia = MediaAsset | 'missing' | 'unknown';
export type AdMediaMap = ReadonlyMap<string, AdMedia>;

export const assetOf = (media: AdMedia | undefined): MediaAsset | null =>
  typeof media === 'object' ? media : null;

/** The library items behind the ad's image IDs: the draft itself has no addresses to show. */
export function useAdMedia(businessId: string, ids: readonly string[]) {
  const api = useEndpoints(createMediaEndpoints);
  const [known, setKnown] = useState<AdMediaMap>(new Map());
  const wanted = [...new Set(ids)].filter((id) => !known.has(id)).join(',');

  useEffect(() => {
    if (wanted === '') return;
    const controller = new AbortController();
    const read = async (id: string): Promise<[string, AdMedia]> => {
      try {
        return [id, await api.get(businessId, id, controller.signal)];
      } catch (error) {
        return [id, isNotFound(error) ? 'missing' : 'unknown'];
      }
    };
    void Promise.all(wanted.split(',').map(read)).then((found) => {
      if (!controller.signal.aborted) setKnown((current) => new Map([...current, ...found]));
    });
    return () => {
      controller.abort();
    };
  }, [api, businessId, wanted]);

  /** Items just picked are known already. */
  const remember = useCallback((assets: readonly MediaAsset[]) => {
    setKnown(
      (current) =>
        new Map<string, AdMedia>([...current, ...assets.map((item) => [item.id, item] as const)]),
    );
  }, []);
  return { media: known, remember };
}

/** The picture, or a quiet placeholder while it is not there. */
export function AdImage({
  media,
  full = false,
  className,
}: {
  media: AdMedia | undefined;
  /** The original file instead of the small preview. */
  full?: boolean;
  className?: string;
}) {
  const asset = assetOf(media);
  // The file of a video is no picture, and may be 200 MB.
  const file = asset?.kind === 'image' ? asset.url : null;
  const small = asset?.thumbnailUrl ?? null;
  return (
    <Picture
      src={full ? (file ?? small) : (small ?? file)}
      alt={asset?.altText ?? ''}
      {...(className === undefined ? {} : { className })}
    />
  );
}

/** A picture by its address, for example one that Facebook made from a video. */
export function Picture({
  src,
  alt = '',
  className,
}: {
  src: string | null;
  alt?: string;
  className?: string;
}) {
  return (
    <span className={cx('block overflow-hidden bg-placeholder', className)}>
      {src ? (
        // R2's public media address (D10, not set up yet) is not a configured Next image host, and
        // Facebook's addresses expire.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} className="size-full object-cover" />
      ) : (
        <span className="grid size-full place-items-center text-fg-muted [&_svg]:size-6">
          <ImageIcon />
        </span>
      )}
    </span>
  );
}

const TYPES: readonly string[] = AD_STEP_LIMITS.image.contentTypes;
/** What Facebook ads can use; size and shape are checked by the server when the step is saved. */
export const canBeAdImage = (asset: MediaAsset) =>
  asset.kind === 'image' && asset.status === 'ready' && TYPES.includes(asset.contentType);

const PAGE_SIZE = 40;

export type AdMediaPickerProps = {
  businessId: string;
  open: boolean;
  onClose: () => void;
  /** How many may be chosen at once; 1 picks with a single click. */
  most: number;
  onPick: (assets: MediaAsset[]) => void;
};

/** Chooses images for the ad from the media library: ready JPG and PNG files only. */
export function AdMediaPicker({ open, onClose, most, ...props }: AdMediaPickerProps) {
  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      size="lg"
      title={most === 1 ? 'Choose an image' : 'Choose images'}
      description={`JPG and PNG images from your Media Library, at least ${String(AD_STEP_LIMITS.image.minSidePx)} pixels wide.`}
    >
      <PickerBody most={most} onClose={onClose} {...props} />
    </Modal>
  );
}

function PickerBody({ businessId, most, onPick, onClose }: Omit<AdMediaPickerProps, 'open'>) {
  const api = useEndpoints(createMediaEndpoints);
  const [folderId, setFolderId] = useState('');
  const [chosen, setChosen] = useState<readonly MediaAsset[]>([]);
  const more = usePendingAction();
  // Only a filter: without it the images are still there.
  const folders = useApiData(`media-folders:${businessId}`, (signal) =>
    api.listFolders(businessId, signal),
  );
  const list = usePagedList(`ad-images:${businessId}:${folderId}`, (cursor, signal) =>
    api.list(
      businessId,
      {
        kind: 'image',
        limit: PAGE_SIZE,
        ...(cursor === undefined ? {} : { cursor }),
        ...(folderId === '' ? {} : { folderId }),
      },
      signal,
    ),
  );
  const { state } = list;
  const found = state.status === 'success' ? state.data : [];
  const images = found.filter(canBeAdImage);
  const hidden = found.length - images.length;
  const folderList = folders.state.status === 'success' ? folders.state.data.data : [];

  const toggle = (asset: MediaAsset) => {
    if (most === 1) {
      onPick([asset]);
      return;
    }
    setChosen((current) =>
      current.some(({ id }) => id === asset.id)
        ? current.filter(({ id }) => id !== asset.id)
        : [...current, asset],
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        {folderList.length > 0 && (
          <Select
            label="Folder"
            className="w-48"
            value={folderId}
            onChange={(event) => {
              setFolderId(event.target.value);
            }}
          >
            <option value="">All folders</option>
            {folderList.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </Select>
        )}
        <div className="flex flex-wrap items-center gap-3">
          {/* A new tab, so nothing typed in the wizard is lost. */}
          <Link
            href={`/b/${businessId}/media` as Route}
            target="_blank"
            className="text-body font-semibold text-brand hover:text-brand-hover"
          >
            Upload in the Media Library
          </Link>
          <Button size="sm" onClick={list.reload}>
            Reload
          </Button>
        </div>
      </div>

      {state.status === 'loading' ? (
        <PageLoading label="Loading your images…" />
      ) : state.status === 'error' ? (
        <PageError message={describeError(state.error)} onRetry={list.reload} />
      ) : images.length === 0 ? (
        <EmptyState
          icon={<ImageIcon />}
          title="No images to choose from"
          description="Upload a JPG or PNG image in the Media Library, then press Reload."
        />
      ) : (
        <ul aria-label="Images" className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
          {images.map((asset) => {
            const position = chosen.findIndex(({ id }) => id === asset.id);
            const small = (asset.width ?? 0) < AD_STEP_LIMITS.image.minSidePx;
            return (
              <li key={asset.id}>
                <button
                  type="button"
                  aria-label={asset.fileName}
                  aria-pressed={most === 1 ? undefined : position >= 0}
                  disabled={position < 0 && chosen.length >= most}
                  className={cx(
                    'relative flex w-full flex-col gap-1 rounded-md border-2 p-1 text-start disabled:opacity-50',
                    position >= 0 ? 'border-brand bg-brand-tint' : 'border-transparent',
                    'hover:border-stroke-hover',
                  )}
                  onClick={() => {
                    toggle(asset);
                  }}
                >
                  <AdImage media={asset} className="aspect-square w-full rounded-md" />
                  {position >= 0 && (
                    <span className="absolute end-2 top-2 grid size-6 place-items-center rounded-full bg-brand text-caption font-semibold text-white">
                      {position + 1}
                    </span>
                  )}
                  <span className="truncate text-caption text-fg">{asset.fileName}</span>
                  <span
                    className={cx('text-caption', small ? 'text-warning-fg' : 'text-fg-subtle')}
                  >
                    {asset.width} × {asset.height}
                    {small && ' · too small'}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {hidden > 0 && (
        <p className="text-caption text-fg-subtle">
          {hidden === 1 ? '1 image is' : `${String(hidden)} images are`} not shown: Facebook ads
          need a JPG or PNG that is ready to use.
        </p>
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
        {most > 1 && (
          <Button
            variant="primary"
            disabled={chosen.length === 0}
            onClick={() => {
              onPick([...chosen]);
            }}
          >
            {chosen.length < 2 ? 'Add image' : `Add ${String(chosen.length)} images`}
          </Button>
        )}
      </div>
    </div>
  );
}
