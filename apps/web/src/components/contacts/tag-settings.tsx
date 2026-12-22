'use client';

import { useState, type SubmitEvent } from 'react';
import { usePendingAction, type MaybePromise } from '@/components/brain/use-pending-action';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { TextField } from '@/components/ui/text-field';

/** One tag as the settings list shows it. */
export type TagSummary = {
  id: string;
  name: string;
  /** Active contacts with this tag. */
  contactCount: number;
};

export type TagSettingsProps = {
  tags: readonly TagSummary[];
  /** Owner and Admin (`business.settings`). Others see the list only. */
  canManage: boolean;
  /** Tag names are at most this long (CONTACT_LIMITS.tagMax). */
  maxLength: number;
  onRename: (id: string, name: string) => MaybePromise;
  /** Removes the tag from every contact (the server answers 204). */
  onDelete: (id: string) => MaybePromise;
  hasMore?: boolean | undefined;
  loadingMore?: boolean | undefined;
  onLoadMore?: (() => void) | undefined;
};

function contactsLabel(count: number): string {
  return count === 1 ? '1 contact' : `${count} contacts`;
}

/**
 * The business's contact tags (D19), alphabetical, with how many contacts use each. Owners and
 * Admins can rename a tag (every contact keeps it under the new name) or delete it (it is removed
 * from every contact, after a confirmation that says how many). Tags are created by adding them
 * to a contact, so there is no "Add tag" here. What is shown is the parent's list, so a change
 * appears only once the server confirms it.
 */
export function TagSettings({
  tags,
  canManage,
  maxLength,
  onRename,
  onDelete,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
}: TagSettingsProps) {
  const [renaming, setRenaming] = useState<TagSummary | null>(null);
  const [newName, setNewName] = useState('');
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const [deleting, setDeleting] = useState<TagSummary | null>(null);
  const rename = usePendingAction();
  const deletion = usePendingAction();

  async function handleRename(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (renaming === null) return;
    const name = newName.trim();
    if (name === '') {
      setNameError('Enter a name.');
      return;
    }
    if (name.length > maxLength) {
      setNameError(`Use at most ${maxLength} characters.`);
      return;
    }
    if (name === renaming.name) {
      setRenaming(null);
      return;
    }
    if (
      tags.some((tag) => tag.id !== renaming.id && tag.name.toLowerCase() === name.toLowerCase())
    ) {
      setNameError('A tag with this name already exists.');
      return;
    }
    setNameError(undefined);
    const id = renaming.id;
    const ok = await rename.run(() => onRename(id, name));
    if (ok) setRenaming(null);
  }

  return (
    <div className="flex flex-col gap-4">
      {tags.length === 0 ? (
        <p className="text-body text-fg-subtle">
          No tags yet. Add one from a contact&apos;s page and it appears here.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-stroke rounded-md border border-stroke">
          {tags.map((tag) => (
            <li
              key={tag.id}
              aria-label={tag.name}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
            >
              <div className="min-w-0">
                <span className="text-body font-semibold break-words text-fg">{tag.name}</span>
                <span className="block text-caption text-fg-subtle">
                  {contactsLabel(tag.contactCount)}
                </span>
              </div>
              {canManage && (
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant="subtle"
                    aria-label={`Rename ${tag.name}`}
                    onClick={() => {
                      rename.clearError();
                      setNameError(undefined);
                      setNewName(tag.name);
                      setRenaming(tag);
                    }}
                  >
                    Rename
                  </Button>
                  <Button
                    size="sm"
                    variant="subtle"
                    aria-label={`Delete ${tag.name}`}
                    onClick={() => {
                      deletion.clearError();
                      setDeleting(tag);
                    }}
                  >
                    Delete
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {hasMore && onLoadMore && (
        <div>
          <Button size="sm" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}

      <Modal
        open={renaming !== null}
        onOpenChange={(open) => {
          if (!open && !rename.pending) setRenaming(null);
        }}
        title={renaming ? `Rename “${renaming.name}”` : 'Rename tag'}
        description="Every contact with this tag keeps it under the new name."
        size="sm"
      >
        <form
          aria-label="Rename tag"
          onSubmit={(event) => void handleRename(event)}
          className="flex flex-col gap-3"
        >
          <TextField
            label="New name"
            value={newName}
            maxLength={maxLength}
            disabled={rename.pending}
            error={nameError}
            onChange={(event) => {
              setNewName(event.target.value);
            }}
          />
          {rename.error && (
            <p role="alert" className="text-caption text-danger">
              {rename.error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              disabled={rename.pending}
              onClick={() => {
                setRenaming(null);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={rename.pending}>
              {rename.pending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open && !deletion.pending) setDeleting(null);
        }}
        title={deleting ? `Delete the tag “${deleting.name}”?` : 'Delete tag?'}
        description={
          deleting
            ? `It is removed from ${contactsLabel(deleting.contactCount)}. The contacts themselves are kept.`
            : undefined
        }
        size="sm"
        footer={
          <>
            <Button
              disabled={deletion.pending}
              onClick={() => {
                setDeleting(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={deletion.pending}
              onClick={() => {
                if (deleting === null) return;
                const id = deleting.id;
                void deletion
                  .run(() => onDelete(id))
                  .then((ok) => {
                    if (ok) setDeleting(null);
                  });
              }}
            >
              {deletion.pending ? 'Deleting…' : 'Delete tag'}
            </Button>
          </>
        }
      >
        {deletion.error && (
          <p role="alert" className="text-caption text-danger">
            {deletion.error}
          </p>
        )}
      </Modal>
    </div>
  );
}
