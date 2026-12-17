'use client';

import { useId, useState, type SubmitEvent } from 'react';
import { usePendingAction, type MaybePromise } from '@/components/brain/use-pending-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Chip, ChipGroup } from '@/components/ui/chip';
import { TextField } from '@/components/ui/text-field';

export type ContactTagsProps = {
  tags: readonly string[];
  /** Tags used elsewhere in the business, offered as suggestions while typing. */
  suggestions?: readonly string[] | undefined;
  /** drafts.write (Owner, Admin, Editor). */
  canEdit: boolean;
  onAdd: (tag: string) => MaybePromise;
  onRemove: (tag: string) => MaybePromise;
};

const MAX_TAG_LENGTH = 50;

/**
 * Tags on one contact. One change at a time (double clicks are safe); the list shown is the
 * parent's, so a tag appears or disappears only after the server confirms.
 */
export function ContactTags({
  tags,
  suggestions = [],
  canEdit,
  onAdd,
  onRemove,
}: ContactTagsProps) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const action = usePendingAction();
  const listId = useId();

  async function handleAdd(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const tag = text.trim();
    if (tag === '') {
      setError('Enter a tag.');
      return;
    }
    if (tag.length > MAX_TAG_LENGTH) {
      setError(`Use at most ${String(MAX_TAG_LENGTH)} characters.`);
      return;
    }
    if (tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
      setError('This contact already has that tag.');
      return;
    }
    setError(null);
    const ok = await action.run(() => onAdd(tag));
    if (ok) setText('');
  }

  if (!canEdit) {
    return tags.length === 0 ? (
      <p className="text-body text-fg-subtle">No tags.</p>
    ) : (
      <ul className="flex flex-wrap gap-1" aria-label="Tags">
        {tags.map((tag) => (
          <li key={tag}>
            <Badge>{tag}</Badge>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {tags.length === 0 ? (
        <p className="text-body text-fg-subtle">No tags yet.</p>
      ) : (
        <ChipGroup label="Tags">
          {tags.map((tag) => (
            <Chip
              key={tag}
              label={tag}
              disabled={action.pending}
              onRemove={() => {
                void action.run(() => onRemove(tag));
              }}
            />
          ))}
        </ChipGroup>
      )}
      <form onSubmit={(event) => void handleAdd(event)} className="flex items-end gap-2">
        <TextField
          className="flex-1"
          label="Add a tag"
          list={suggestions.length > 0 ? listId : undefined}
          value={text}
          disabled={action.pending}
          error={error ?? undefined}
          onChange={(event) => {
            setText(event.target.value);
            setError(null);
          }}
        />
        {suggestions.length > 0 && (
          <datalist id={listId}>
            {suggestions
              .filter((tag) => !tags.includes(tag))
              .map((tag) => (
                <option key={tag} value={tag} />
              ))}
          </datalist>
        )}
        <Button type="submit" disabled={action.pending}>
          Add
        </Button>
      </form>
      {action.error && (
        <p role="alert" className="text-caption text-danger">
          {action.error}
        </p>
      )}
    </div>
  );
}
