'use client';

import { useState } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { TextAreaField } from '@/components/ui/text-area-field';
import { TextField } from '@/components/ui/text-field';
import { formatDate, formatFileSize } from '@/lib/format';
import {
  MEDIA_LIMITS,
  parseTags,
  validateMediaEdit,
  type MediaAsset,
  type MediaEdit,
  type MediaEditErrors,
  type MediaFolder,
} from './media-model';

export type MediaDetailsDialogProps = {
  /** null: closed. */
  asset: MediaAsset | null;
  folders: readonly MediaFolder[];
  business: { locale: string; timezone: string };
  canEdit: boolean;
  canDelete: boolean;
  onClose: () => void;
  /** PATCH …/media/{id}. Throw to show a failure. */
  onSave: (id: string, edit: MediaEdit) => Promise<void>;
  /** DELETE …/media/{id}: the stored file goes 30 days later. Throw to show a failure. */
  onDelete: (id: string) => Promise<void>;
};

/** One file: preview, details, alt text, tags and folder, and delete with a confirmation step. */
export function MediaDetailsDialog({ asset, onClose, ...props }: MediaDetailsDialogProps) {
  return (
    <Modal
      open={asset !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={asset?.fileName ?? ''}
      size="lg"
      closeOnBackdropClick={false}
    >
      {/* Keyed by file, so the form starts from each file's saved values. */}
      {asset && <DetailsBody key={asset.id} asset={asset} onClose={onClose} {...props} />}
    </Modal>
  );
}

function DetailsBody({
  asset,
  folders,
  business,
  canEdit,
  canDelete,
  onClose,
  onSave,
  onDelete,
}: Omit<MediaDetailsDialogProps, 'asset'> & { asset: MediaAsset }) {
  const [altText, setAltText] = useState(asset.altText);
  const [tagsText, setTagsText] = useState(asset.tags.join(', '));
  const [folderId, setFolderId] = useState(asset.folderId ?? '');
  const [errors, setErrors] = useState<MediaEditErrors>({});
  const [saved, setSaved] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const save = usePendingAction();
  const remove = usePendingAction();
  const busy = save.pending || remove.pending;

  const edit: MediaEdit = {
    altText: altText.trim(),
    tags: parseTags(tagsText),
    folderId: folderId === '' ? null : folderId,
  };
  const changed =
    edit.altText !== asset.altText ||
    edit.tags.join('\n') !== asset.tags.join('\n') ||
    edit.folderId !== asset.folderId;

  function handleSave() {
    const problems = validateMediaEdit(edit);
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;
    void save
      .run(() => onSave(asset.id, edit))
      .then((done) => {
        setSaved(done);
      });
  }

  const dimensions =
    asset.width !== null && asset.height !== null
      ? `${String(asset.width)} × ${String(asset.height)} px`
      : null;

  return (
    <div className="flex flex-col gap-5 md:flex-row">
      <div className="flex shrink-0 flex-col gap-2 md:w-64">
        <Preview asset={asset} />
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption">
          <dt className="text-fg-muted">Type</dt>
          <dd className="text-fg">{asset.kind === 'image' ? 'Image' : 'Video'}</dd>
          <dt className="text-fg-muted">Size</dt>
          <dd className="text-fg">{formatFileSize(asset.sizeBytes, business.locale)}</dd>
          {dimensions && (
            <>
              <dt className="text-fg-muted">Dimensions</dt>
              <dd className="text-fg">{dimensions}</dd>
            </>
          )}
          <dt className="text-fg-muted">Uploaded</dt>
          <dd className="text-fg">{formatDate(asset.createdAt, business)}</dd>
        </dl>
        {asset.status === 'failed' && asset.failureReason && (
          <p role="alert" className="text-caption text-danger-fg">
            {asset.failureReason}
          </p>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {asset.kind === 'image' && (
          <TextAreaField
            label="Alt text"
            rows={3}
            value={altText}
            maxLength={MEDIA_LIMITS.altText}
            disabled={!canEdit || busy}
            error={errors.altText}
            hint="Describe the image for people who cannot see it, and for search engines."
            onChange={(event) => {
              setAltText(event.target.value);
              setSaved(false);
            }}
          />
        )}
        <TextField
          label="Tags"
          value={tagsText}
          disabled={!canEdit || busy}
          error={errors.tags}
          hint="Separate tags with commas."
          onChange={(event) => {
            setTagsText(event.target.value);
            setSaved(false);
          }}
        />
        <Select
          label="Folder"
          value={folderId}
          disabled={!canEdit || busy}
          onChange={(event) => {
            setFolderId(event.target.value);
            setSaved(false);
          }}
        >
          <option value="">No folder</option>
          {folders.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {folder.name}
            </option>
          ))}
        </Select>

        {(save.error ?? remove.error) && (
          <p role="alert" className="text-body text-danger-fg">
            {save.error ?? remove.error}
          </p>
        )}
        {/* Any edit clears `saved`, so this never claims unsaved changes are saved. */}
        {saved && (
          <p role="status" className="text-body text-fg">
            Saved.
          </p>
        )}

        {confirmDelete ? (
          <div
            role="group"
            aria-label="Confirm delete"
            className="flex flex-col gap-3 rounded-md bg-danger-tint px-3 py-3"
          >
            <p className="text-body text-fg">
              Delete {asset.fileName}? It leaves your library now and cannot be brought back. The
              stored file is deleted after 30 days; ads, pages or posts that use it will lose it.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="subtle"
                disabled={remove.pending}
                onClick={() => {
                  setConfirmDelete(false);
                }}
              >
                Keep it
              </Button>
              <Button
                variant="danger"
                disabled={remove.pending}
                aria-busy={remove.pending || undefined}
                onClick={() => {
                  void remove
                    .run(() => onDelete(asset.id))
                    .then((done) => {
                      if (done) onClose();
                    });
                }}
              >
                {remove.pending ? 'Deleting…' : 'Delete file'}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {canDelete ? (
              <Button
                variant="subtle"
                className="text-danger-fg"
                disabled={busy}
                onClick={() => {
                  setConfirmDelete(true);
                }}
              >
                Delete
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button variant="subtle" disabled={busy} onClick={onClose}>
                Close
              </Button>
              {canEdit && (
                <Button
                  variant="primary"
                  disabled={busy || !changed}
                  aria-busy={save.pending || undefined}
                  onClick={handleSave}
                >
                  {save.pending ? 'Saving…' : 'Save'}
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Preview({ asset }: { asset: MediaAsset }) {
  if (asset.status !== 'ready' || asset.url === null) {
    return (
      <div className="grid aspect-square place-items-center rounded-md bg-placeholder text-caption text-fg-muted">
        {asset.status === 'failed' ? (
          <Badge tone="danger">Not usable</Badge>
        ) : (
          <Badge>Preparing preview</Badge>
        )}
      </div>
    );
  }
  if (asset.kind === 'video') {
    return (
      <video
        src={asset.url}
        poster={asset.thumbnailUrl ?? undefined}
        controls
        preload="metadata"
        className="aspect-square w-full rounded-md bg-dark object-contain"
      >
        <track kind="captions" />
      </video>
    );
  }
  return (
    // R2's public media address (decision D10, not set up yet) is not a configured Next image host.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={asset.url}
      alt={asset.altText}
      className="aspect-square w-full rounded-md bg-placeholder object-contain"
    />
  );
}
