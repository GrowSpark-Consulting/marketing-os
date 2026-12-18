'use client';

import { useState, type SubmitEvent } from 'react';
import { AiDraftBadge } from '@/components/ai/ai-draft-badge';
import { AiWorkingState } from '@/components/ai/ai-working-state';
import { WriteWithAiButton } from '@/components/ai/write-with-ai-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { UserFacingError } from '@/lib/api/errors';
import {
  BrainFieldInput,
  BrainValueView,
  formatBrainValue,
  fromEditValue,
  toEditValue,
  type BrainEditValue,
} from './brain-field-input';
import { isBlankValue, supportsWriteWithAi, type BrainField, type BrainValue } from './brain-model';
import { useDraftDecisionLock } from './draft-decision-lock';
import { usePendingAction, type MaybePromise } from './use-pending-action';

export type DraftDecision = 'accept' | 'reject';

/**
 * What "Write with AI" produced: a new draft on the field (the parent puts it in `field.draft`), or
 * nothing to write. A UI result, not an API shape (contract-requests/brain-ai-and-brochure.md).
 */
export type WriteWithAiResult = 'drafted' | 'empty';

/** Quick instructions in the Write with AI panel (Week 2 Backend Plan, day 9 examples). */
const AI_INSTRUCTIONS = ['Shorter', 'More formal'] as const;

export type BrainFieldRowProps = {
  field: BrainField;
  /** The member may edit drafts (`drafts.write`). Hiding controls is not the security check. */
  canEdit: boolean;
  /** Save a hand edit. The editor waits for the promise and shows a thrown error. */
  onSave: (value: BrainValue) => MaybePromise;
  /** Accept or reject this field's pending AI draft. */
  onDecideDraft: (decision: DraftDecision) => MaybePromise;
  /**
   * Ask the AI for a draft of this field, with an optional instruction. Resolves when the job is
   * done; the draft then arrives in `field.draft`. Omit it to hide "Write with AI". A thrown error
   * is shown with Try again.
   */
  onWriteWithAi?: ((instruction: string | undefined) => Promise<WriteWithAiResult>) | undefined;
};

/**
 * One Brain field: the accepted value, a hand edit, and a pending AI draft shown beside the
 * accepted value. The draft never replaces the accepted value until the user clicks Accept
 * (Week 2 exit gate: "AI drafts are visibly unaccepted until confirmed").
 */
export function BrainFieldRow({
  field,
  canEdit,
  onSave,
  onDecideDraft,
  onWriteWithAi,
}: BrainFieldRowProps) {
  const [editing, setEditing] = useState(false);
  const [edit, setEdit] = useState<BrainEditValue>({ kind: 'text', text: '' });
  const save = usePendingAction();
  const lock = useDraftDecisionLock();
  const decide = usePendingAction(lock);
  // Writing a draft shares the editor's draft lock: no Accept, Reject or Accept all can act on
  // this field's draft while a new one is being written, and only one AI write runs at a time.
  const ai = usePendingAction(lock);
  const [aiEmpty, setAiEmpty] = useState(false);
  const [lastInstruction, setLastInstruction] = useState<string | undefined>(undefined);

  const editable = canEdit && !field.readOnly;
  const offersAi = editable && onWriteWithAi !== undefined && supportsWriteWithAi(field);
  // A hand edit, a draft decision and an AI write all touch this field: one runs at a time.
  const busy = save.pending || decide.pending || ai.pending;
  // Accept/Reject also wait while any other draft decision in the editor runs (Accept all, ...).
  const decisionBusy = busy || lock.busy;
  const missing = field.required && isBlankValue(field.accepted);

  function startEdit() {
    setEdit(toEditValue(field, field.accepted));
    save.clearError();
    setEditing(true);
  }

  function writeWithAi(instruction: string | undefined) {
    if (!onWriteWithAi) return;
    setLastInstruction(instruction);
    setAiEmpty(false);
    let result: WriteWithAiResult = 'drafted';
    void ai
      .run(async () => {
        result = await onWriteWithAi(instruction);
      })
      .then((done) => {
        if (done) setAiEmpty(result === 'empty');
      });
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = fromEditValue(field, edit);
    const saved = await save.run(() => {
      const problem = field.validate?.(value) ?? null;
      if (problem !== null) throw new UserFacingError(problem);
      return onSave(value);
    });
    if (saved) setEditing(false);
  }

  return (
    <div className="flex min-w-0 flex-col gap-2 py-3">
      {editing ? (
        <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-2">
          <BrainFieldInput
            field={field}
            edit={edit}
            onChange={setEdit}
            error={save.error ?? undefined}
            disabled={busy}
          />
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
            <BrainValueView field={field} value={field.accepted} />
          </div>
          {editable && !ai.pending && (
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

      {offersAi && !editing && (
        <WriteWithAiButton
          working={ai.pending}
          disabled={busy || lock.busy}
          instructions={AI_INSTRUCTIONS}
          onRequestDraft={writeWithAi}
        />
      )}
      {ai.pending && <AiWorkingState phase="working" taskLabel={`Writing ${field.label}…`} />}
      {ai.error && !ai.pending && (
        <AiWorkingState
          phase="failed"
          taskLabel={`Could not write ${field.label}`}
          errorMessage={ai.error}
          onRetry={
            lock.busy
              ? undefined
              : () => {
                  writeWithAi(lastInstruction);
                }
          }
        />
      )}
      {aiEmpty && (
        <p role="status" className="text-caption text-fg-subtle">
          The AI could not write anything for {field.label}. Add more details to your Brain, then
          try again.
        </p>
      )}

      {field.draft !== null && (
        <>
          <AiDraftBadge
            draftText={formatBrainValue(field, field.draft)}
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
