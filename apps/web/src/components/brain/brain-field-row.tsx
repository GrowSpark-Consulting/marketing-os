'use client';

import { useState, type SubmitEvent } from 'react';
import { AiDraftBadge } from '@/components/ai/ai-draft-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TextAreaField } from '@/components/ui/text-area-field';
import { TextField } from '@/components/ui/text-field';
import { isBlankValue, type BrainField, type BrainValue } from './brain-model';
import { useDraftDecisionLock } from './draft-decision-lock';
import { usePendingAction, type MaybePromise } from './use-pending-action';

export type DraftDecision = 'accept' | 'reject';

export type BrainFieldRowProps = {
  field: BrainField;
  /** The member may edit drafts (`drafts.write`). Hiding controls is not the security check. */
  canEdit: boolean;
  /** Save a hand edit. The editor waits for the promise and shows a thrown error. */
  onSave: (value: BrainValue) => MaybePromise;
  /** Accept or reject this field's pending AI draft. */
  onDecideDraft: (decision: DraftDecision) => MaybePromise;
};

function toEditText(value: BrainValue | null): string {
  if (value === null) return '';
  return typeof value === 'string' ? value : value.join('\n');
}

function fromEditText(field: BrainField, text: string): BrainValue {
  if (field.kind === 'list') {
    return text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
  }
  return text.trim();
}

function ValueView({ value }: { value: BrainValue | null }) {
  if (isBlankValue(value)) {
    return <p className="text-body text-fg-subtle">Not filled in</p>;
  }
  if (typeof value === 'string') {
    return <p className="text-body whitespace-pre-wrap break-words text-fg">{value}</p>;
  }
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Values">
      {value?.map((entry, index) => (
        // Entries may repeat ("Chennai" twice), so the position is part of the key.
        <li key={`${String(index)}-${entry}`}>
          <Badge>{entry}</Badge>
        </li>
      ))}
    </ul>
  );
}

function draftText(value: BrainValue): string {
  return typeof value === 'string' ? value : value.join(', ');
}

/**
 * One Brain field: the accepted value, a hand edit, and a pending AI draft shown beside the
 * accepted value. The draft never replaces the accepted value until the user clicks Accept
 * (Week 2 exit gate: "AI drafts are visibly unaccepted until confirmed").
 */
export function BrainFieldRow({ field, canEdit, onSave, onDecideDraft }: BrainFieldRowProps) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const save = usePendingAction();
  const lock = useDraftDecisionLock();
  const decide = usePendingAction(lock);

  const editable = canEdit && !field.readOnly;
  // A hand edit and a draft decision both write this field: only one runs at a time.
  const busy = save.pending || decide.pending;
  // Accept/Reject also wait while any other draft decision in the editor runs (Accept all, ...).
  const decisionBusy = busy || lock.busy;
  const missing = field.required && isBlankValue(field.accepted);

  function startEdit() {
    setText(toEditText(field.accepted));
    save.clearError();
    setEditing(true);
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const saved = await save.run(() => onSave(fromEditText(field, text)));
    if (saved) setEditing(false);
  }

  const inputProps = {
    label: field.label,
    hint: field.kind === 'list' ? 'One per line.' : field.hint,
    error: save.error ?? undefined,
    value: text,
    disabled: busy,
    onChange: (event: { target: { value: string } }) => {
      setText(event.target.value);
    },
  };

  return (
    <div className="flex min-w-0 flex-col gap-2 py-3">
      {editing ? (
        <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-2">
          {field.kind === 'longText' || field.kind === 'list' ? (
            <TextAreaField {...inputProps} rows={field.kind === 'list' ? 4 : 3} />
          ) : (
            <TextField {...inputProps} type={field.kind === 'url' ? 'url' : 'text'} />
          )}
          {save.error && (
            <p role="alert" className="sr-only">
              {save.error}
            </p>
          )}
          <div className="flex items-center gap-2">
            <Button size="sm" type="submit" disabled={busy}>
              {save.pending ? 'Saving…' : 'Save'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-body font-semibold text-fg">{field.label}</h3>
              {missing && <Badge tone="warning">Missing</Badge>}
              {field.readOnly && <Badge>From your website</Badge>}
            </div>
            <ValueView value={field.accepted} />
          </div>
          {editable && (
            <Button
              size="sm"
              variant="subtle"
              aria-label={`Edit ${field.label}`}
              onClick={startEdit}
            >
              Edit
            </Button>
          )}
        </div>
      )}

      {field.draft !== null && (
        <>
          <AiDraftBadge
            draftText={draftText(field.draft)}
            readOnly={!canEdit}
            busy={decisionBusy}
            onAccept={() => void decide.run(() => onDecideDraft('accept'))}
            onReject={() => void decide.run(() => onDecideDraft('reject'))}
          />
          {decide.error && (
            <p role="alert" className="text-caption text-danger-fg">
              {decide.error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
