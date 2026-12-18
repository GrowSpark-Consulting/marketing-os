'use client';

import { useState, type SubmitEvent } from 'react';
import { usePendingAction, type MaybePromise } from '@/components/brain/use-pending-action';
import { Button } from '@/components/ui/button';
import { TextAreaField } from '@/components/ui/text-area-field';

export type AddNoteFormProps = {
  /** POST …/notes. Throw to show a failure; the text is kept for a retry. */
  onAdd: (text: string) => MaybePromise;
};

/** CONTACT_LIMITS.noteMax. */
const NOTE_MAX = 2000;

/** A note on the contact's timeline (Owner, Admin, Editor). */
export function AddNoteForm({ onAdd }: AddNoteFormProps) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const action = usePendingAction();

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const note = text.trim();
    if (note === '') {
      setError('Write the note first.');
      return;
    }
    setError(null);
    if (await action.run(() => onAdd(note))) setText('');
  }

  return (
    <form aria-label="New note" className="flex flex-col gap-2" onSubmit={(e) => void submit(e)}>
      <TextAreaField
        label="Add a note"
        rows={2}
        maxLength={NOTE_MAX}
        value={text}
        disabled={action.pending}
        error={error ?? action.error ?? undefined}
        onChange={(event) => {
          setText(event.target.value);
          setError(null);
        }}
      />
      <Button type="submit" size="sm" className="self-end" disabled={action.pending}>
        Add note
      </Button>
    </form>
  );
}
