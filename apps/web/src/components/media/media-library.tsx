'use client';

import { useState } from 'react';
import type { UploadProgress } from '@/components/brain/brochure-upload';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Chip, ChipGroup } from '@/components/ui/chip';
import { EmptyState } from '@/components/ui/empty-state';
import { ImageIcon, InfoIcon } from '@/components/ui/icons';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { TextField } from '@/components/ui/text-field';
import { cx } from '@/lib/cx';
import { MediaDetailsDialog } from './media-details-dialog';
import {
  ALL_MEDIA,
  MEDIA_LIMITS,
  hasActiveFilter,
  type MediaAsset,
  type MediaEdit,
  type MediaFilters,
  type MediaFolder,
  type MediaFormat,
  type MediaKind,
} from './media-model';
import { MediaUpload } from './media-upload';

export type MediaListState =
  | { status: 'loading' }
  | { status: 'error'; message: string; onRetry: () => void }
  | { status: 'ready'; assets: readonly MediaAsset[]; hasMore: boolean };

export type MediaLibraryProps = {
  state: MediaListState;
  folders: readonly MediaFolder[];
  /** Tags in use in this business, for the filter. */
  tags: readonly string[];
  /** Controlled: the server filters the list. */
  filters: MediaFilters;
  onFiltersChange: (filters: MediaFilters) => void;
  /** Next page (cursor pagination). Throw to show a failure. */
  onLoadMore: () => Promise<void>;
  formats: readonly MediaFormat[];
  business: { locale: string; timezone: string };
  onUpload: (file: File, progress: UploadProgress) => Promise<void>;
  onSave: (id: string, edit: MediaEdit) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  /** Omitted: no "New folder" button. */
  onCreateFolder?: ((name: string) => Promise<void>) | undefined;
  /** Upload and edit. Hiding controls is not the security check (rule 11). */
  canEdit: boolean;
  canDelete: boolean;
};

const KINDS: readonly { value: MediaKind | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'image', label: 'Images' },
  { value: 'video', label: 'Videos' },
];

/**
 * The media library (Week 2, day 12): upload with progress, filter by folder, type and tag,
 * thumbnails, and a details dialog for alt text, tags, folder and delete.
 */
export function MediaLibrary({
  state,
  folders,
  tags,
  filters,
  onFiltersChange,
  onLoadMore,
  formats,
  business,
  onUpload,
  onSave,
  onDelete,
  onCreateFolder,
  canEdit,
  canDelete,
}: MediaLibraryProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const more = usePendingAction();
  const assets = state.status === 'ready' ? state.assets : [];
  // Looked up by ID, so the dialog shows the latest server values after a save.
  const open = assets.find((asset) => asset.id === openId) ?? null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {canEdit ? (
        <MediaUpload formats={formats} locale={business.locale} onUpload={onUpload} />
      ) : (
        <p className="flex items-start gap-2 text-body text-fg-subtle">
          <InfoIcon className="mt-0.5 shrink-0" aria-hidden="true" />
          You can browse the media. Ask an Owner, Admin or Editor to upload or change files.
        </p>
      )}

      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <Select
          label="Folder"
          className="w-48"
          value={filters.folderId ?? ''}
          onChange={(event) => {
            onFiltersChange({ ...filters, folderId: event.target.value || null });
          }}
        >
          <option value="">All folders</option>
          {folders.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {folder.name}
            </option>
          ))}
        </Select>
        <Select
          label="Tag"
          className="w-44"
          value={filters.tag ?? ''}
          onChange={(event) => {
            onFiltersChange({ ...filters, tag: event.target.value || null });
          }}
        >
          <option value="">Any tag</option>
          {tags.map((tag) => (
            <option key={tag} value={tag}>
              {tag}
            </option>
          ))}
        </Select>
        <ChipGroup label="Type" className="pb-1">
          {KINDS.map((kind) => (
            <Chip
              key={kind.value}
              label={kind.label}
              selected={filters.kind === kind.value}
              onSelectedChange={() => {
                onFiltersChange({ ...filters, kind: kind.value });
              }}
            />
          ))}
        </ChipGroup>
        {canEdit && onCreateFolder && (
          <Button
            className="mb-0.5 ms-auto"
            onClick={() => {
              setNewFolderOpen(true);
            }}
          >
            New folder
          </Button>
        )}
      </div>

      {state.status === 'loading' && (
        <SkeletonGroup
          label="Loading media…"
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
        >
          {Array.from({ length: 10 }, (_, index) => (
            <Skeleton key={index} className="aspect-square" />
          ))}
        </SkeletonGroup>
      )}

      {state.status === 'error' && (
        <div role="alert" className="flex flex-col items-start gap-3">
          <p className="text-body text-fg">{state.message}</p>
          <Button size="sm" onClick={state.onRetry}>
            Try again
          </Button>
        </div>
      )}

      {state.status === 'ready' &&
        (assets.length === 0 ? (
          hasActiveFilter(filters) ? (
            <EmptyState
              icon={<ImageIcon />}
              title="Nothing matches"
              description="No files match these filters."
              action={
                <Button
                  onClick={() => {
                    onFiltersChange(ALL_MEDIA);
                  }}
                >
                  Clear filters
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={<ImageIcon />}
              title="No media yet"
              description="Upload images and videos to use them in ads, pages and posts."
            />
          )
        ) : (
          <ul
            aria-label="Media"
            className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
          >
            {assets.map((asset) => (
              <li key={asset.id}>
                <Tile
                  asset={asset}
                  onOpen={() => {
                    setOpenId(asset.id);
                  }}
                />
              </li>
            ))}
          </ul>
        ))}

      {state.status === 'ready' && state.hasMore && (
        <div className="flex flex-col items-center gap-2">
          {more.error && (
            <p role="alert" className="text-caption text-danger-fg">
              {more.error}
            </p>
          )}
          <Button
            disabled={more.pending}
            aria-busy={more.pending || undefined}
            onClick={() => {
              void more.run(onLoadMore);
            }}
          >
            {more.pending ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}

      <MediaDetailsDialog
        asset={open}
        folders={folders}
        business={business}
        canEdit={canEdit}
        canDelete={canDelete}
        onClose={() => {
          setOpenId(null);
        }}
        onSave={onSave}
        onDelete={onDelete}
      />

      {onCreateFolder && (
        <NewFolderDialog
          open={newFolderOpen}
          existing={folders}
          onClose={() => {
            setNewFolderOpen(false);
          }}
          onCreate={onCreateFolder}
        />
      )}
    </div>
  );
}

function Tile({ asset, onOpen }: { asset: MediaAsset; onOpen: () => void }) {
  const missingAlt = asset.kind === 'image' && asset.status === 'ready' && !asset.altText.trim();
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${asset.fileName}${asset.status === 'processing' ? ', preparing' : ''}${asset.status === 'failed' ? ', not usable' : ''}`}
      className="group flex w-full flex-col gap-1.5 rounded-md text-start focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
    >
      <span className="relative block aspect-square w-full overflow-hidden rounded-md bg-placeholder">
        {asset.thumbnailUrl ? (
          // R2's public media address (D10, not set up yet) is not a configured Next image host.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={asset.thumbnailUrl}
            alt=""
            loading="lazy"
            className="size-full object-cover transition-transform duration-200 group-hover:scale-[1.03] motion-reduce:transition-none"
          />
        ) : (
          <span className="grid size-full place-items-center text-fg-muted [&_svg]:size-8">
            <ImageIcon />
          </span>
        )}
        <span className="absolute start-1.5 top-1.5 flex flex-wrap gap-1">
          {asset.kind === 'video' && <Badge>Video</Badge>}
          {asset.status === 'processing' && <Badge tone="brand">Preparing</Badge>}
          {asset.status === 'failed' && <Badge tone="danger">Not usable</Badge>}
          {missingAlt && <Badge tone="warning">No alt text</Badge>}
        </span>
      </span>
      <span
        className={cx(
          'truncate text-caption',
          asset.status === 'failed' ? 'text-fg-muted' : 'text-fg',
        )}
      >
        {asset.fileName}
      </span>
    </button>
  );
}

function NewFolderDialog({
  open,
  existing,
  onClose,
  onCreate,
}: {
  open: boolean;
  existing: readonly MediaFolder[];
  onClose: () => void;
  onCreate: (name: string) => Promise<void>;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="New folder"
      size="sm"
    >
      {open && <NewFolderForm existing={existing} onClose={onClose} onCreate={onCreate} />}
    </Modal>
  );
}

function NewFolderForm({
  existing,
  onClose,
  onCreate,
}: {
  existing: readonly MediaFolder[];
  onClose: () => void;
  onCreate: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = usePendingAction();

  function submit(event: { preventDefault: () => void }) {
    event.preventDefault();
    const trimmed = name.trim();
    const problem =
      trimmed === ''
        ? 'Enter a name.'
        : trimmed.length > MEDIA_LIMITS.folderName
          ? `Keep it under ${String(MEDIA_LIMITS.folderName)} characters.`
          : existing.some((folder) => folder.name.toLowerCase() === trimmed.toLowerCase())
            ? 'A folder with this name already exists.'
            : null;
    setError(problem);
    if (problem) return;
    void create
      .run(() => onCreate(trimmed))
      .then((done) => {
        if (done) onClose();
      });
  }

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      <TextField
        label="Folder name"
        value={name}
        maxLength={MEDIA_LIMITS.folderName}
        error={error ?? create.error ?? undefined}
        disabled={create.pending}
        autoFocus
        onChange={(event) => {
          setName(event.target.value);
          setError(null);
        }}
      />
      <div className="flex justify-end gap-2">
        <Button variant="subtle" onClick={onClose} disabled={create.pending}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={create.pending}>
          {create.pending ? 'Creating…' : 'Create folder'}
        </Button>
      </div>
    </form>
  );
}
