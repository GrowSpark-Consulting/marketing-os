'use client';

import { useId, useState, type SubmitEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Modal } from '@/components/ui/modal';
import { TextAreaField } from '@/components/ui/text-area-field';
import { TextField } from '@/components/ui/text-field';
import { formatCalendarDay, formatMoney, moneyToInputText } from '@/lib/format';
import type { DraftDecision } from './brain-field-row';
import {
  validateBrainItem,
  type BrainItem,
  type BrainItemErrors,
  type BrainItemInput,
  type BrainItemKind,
  type BrainItemValue,
} from './brain-model';
import { useDraftDecisionLock } from './draft-decision-lock';
import { usePendingAction, type MaybePromise } from './use-pending-action';

const COPY: Record<
  BrainItemKind,
  { title: string; description: string; singular: string; plural: string }
> = {
  service: {
    title: 'Services',
    description: 'What you sell, with prices the AI may quote.',
    singular: 'service',
    plural: 'services',
  },
  offer: {
    title: 'Offers',
    description: 'Current deals, with the dates they run.',
    singular: 'offer',
    plural: 'offers',
  },
  audience: {
    title: 'Audiences',
    description: 'The customers you want to reach.',
    singular: 'audience',
    plural: 'audiences',
  },
};

export type BrainItemListProps = {
  kind: BrainItemKind;
  items: readonly BrainItem[];
  canEdit: boolean;
  /** The business currency (ISO 4217) for new prices. */
  currency: string;
  locale: string;
  /** Create (id null) or update an item. The list waits for the promise and shows a thrown error. */
  onSave: (id: string | null, value: BrainItemValue) => MaybePromise;
  onDelete: (id: string) => MaybePromise;
  onDecideDraft: (id: string, decision: DraftDecision) => MaybePromise;
};

function itemMeta(item: BrainItem, kind: BrainItemKind, locale: string): string | null {
  if (kind === 'service') {
    const note = item.priceNote ?? null;
    if (item.price)
      return note
        ? `${formatMoney(item.price, locale)} · ${note}`
        : formatMoney(item.price, locale);
    return note ?? 'Price on request';
  }
  if (kind === 'offer') {
    const day = (value: string | null | undefined) =>
      value ? formatCalendarDay(value, locale, { dateStyle: 'medium' }) : null;
    const start = day(item.startsOn);
    const end = day(item.endsOn);
    if (start && end) return `${start} – ${end}`;
    if (start) return `From ${start}`;
    if (end) return `Until ${end}`;
    return 'No end date';
  }
  return null;
}

function ItemRow({
  item,
  kind,
  canEdit,
  locale,
  onEdit,
  onDelete,
  onDecideDraft,
}: {
  item: BrainItem;
  kind: BrainItemKind;
  canEdit: boolean;
  locale: string;
  onEdit: () => void;
  onDelete: () => void;
  onDecideDraft: BrainItemListProps['onDecideDraft'];
}) {
  const titleId = useId();
  const lock = useDraftDecisionLock();
  const decide = usePendingAction(lock);
  // Any draft decision in the editor (this item's, a field's, Accept all) locks the row's actions.
  const busy = decide.pending || lock.busy;
  const meta = itemMeta(item, kind, locale);
  const isDraft = item.status === 'draft';

  return (
    <li
      aria-labelledby={titleId}
      className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span id={titleId} className="text-body font-semibold text-fg">
            {item.title}
          </span>
          {isDraft && <Badge tone="brand">AI draft</Badge>}
        </div>
        {meta && <span className="text-caption text-fg-muted">{meta}</span>}
        {item.description && (
          <p className="text-body whitespace-pre-wrap break-words text-fg-subtle">
            {item.description}
          </p>
        )}
        {decide.error && (
          <p role="alert" className="text-caption text-danger-fg">
            {decide.error}
          </p>
        )}
      </div>
      {canEdit && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {isDraft && (
            <>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void decide.run(() => onDecideDraft(item.id, 'accept'))}
              >
                Accept
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => void decide.run(() => onDecideDraft(item.id, 'reject'))}
              >
                Reject
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="subtle"
            aria-label={`Edit ${item.title}`}
            disabled={busy}
            onClick={onEdit}
          >
            Edit
          </Button>
          <Button
            size="sm"
            variant="subtle"
            aria-label={`Delete ${item.title}`}
            disabled={busy}
            onClick={onDelete}
          >
            Delete
          </Button>
        </div>
      )}
    </li>
  );
}

function toInput(item: BrainItem | null, currency: string): BrainItemInput {
  return {
    title: item?.title ?? '',
    description: item?.description ?? '',
    priceText: item?.price ? moneyToInputText(item.price) : '',
    priceNote: item?.priceNote ?? '',
    currency: item?.price?.currency ?? currency,
    startsOn: item?.startsOn ?? '',
    endsOn: item?.endsOn ?? '',
  };
}

function ItemFormDialog({
  kind,
  item,
  currency,
  onClose,
  onSave,
}: {
  kind: BrainItemKind;
  /** null: a new item. */
  item: BrainItem | null;
  currency: string;
  onClose: () => void;
  onSave: BrainItemListProps['onSave'];
}) {
  const formId = useId();
  const [input, setInput] = useState<BrainItemInput>(() => toInput(item, currency));
  const [errors, setErrors] = useState<BrainItemErrors>({});
  const save = usePendingAction();
  const { singular } = COPY[kind];
  const title = item ? `Edit ${singular}` : `Add ${singular}`;

  function set(key: Exclude<keyof BrainItemInput, 'currency'>) {
    return (event: { target: { value: string } }) => {
      setInput((current) => ({ ...current, [key]: event.target.value }));
    };
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = validateBrainItem(kind, input);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    if (await save.run(() => onSave(item?.id ?? null, result.value))) onClose();
  }

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open && !save.pending) onClose();
      }}
      title={title}
      closeOnBackdropClick={false}
      footer={
        <>
          <Button variant="secondary" disabled={save.pending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={save.pending}>
            {save.pending ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        onSubmit={(event) => void handleSubmit(event)}
        className="flex flex-col gap-3"
      >
        <TextField
          label="Name"
          required
          data-autofocus
          value={input.title}
          error={errors.title}
          disabled={save.pending}
          onChange={set('title')}
        />
        <TextAreaField
          label="Description"
          value={input.description}
          disabled={save.pending}
          onChange={set('description')}
        />
        {kind === 'service' && (
          <TextField
            label={`Price (${input.currency})`}
            inputMode="decimal"
            hint="Leave empty for “price on request”."
            value={input.priceText}
            error={errors.price}
            disabled={save.pending}
            onChange={set('priceText')}
          />
        )}
        {kind === 'service' && (
          <TextField
            label="Note about the price"
            hint="Optional, for example “from”, “per month” or “price on request”."
            value={input.priceNote}
            error={errors.priceNote}
            disabled={save.pending}
            onChange={set('priceNote')}
          />
        )}
        {kind === 'offer' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label="Starts on"
              type="date"
              value={input.startsOn}
              error={errors.startsOn}
              disabled={save.pending}
              onChange={set('startsOn')}
            />
            <TextField
              label="Ends on"
              type="date"
              value={input.endsOn}
              error={errors.endsOn}
              disabled={save.pending}
              onChange={set('endsOn')}
            />
          </div>
        )}
        {save.error && (
          <p role="alert" className="text-caption text-danger-fg">
            {save.error}
          </p>
        )}
      </form>
    </Modal>
  );
}

function DeleteDialog({
  kind,
  item,
  onClose,
  onDelete,
}: {
  kind: BrainItemKind;
  item: BrainItem;
  onClose: () => void;
  onDelete: BrainItemListProps['onDelete'];
}) {
  const remove = usePendingAction();
  return (
    <Modal
      open
      size="sm"
      onOpenChange={(open) => {
        if (!open && !remove.pending) onClose();
      }}
      title={`Delete this ${COPY[kind].singular}?`}
      description={`“${item.title}” will no longer be used by the AI.`}
      footer={
        <>
          <Button variant="secondary" disabled={remove.pending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={remove.pending}
            onClick={() => {
              void remove
                .run(() => onDelete(item.id))
                .then((done) => {
                  if (done) onClose();
                });
            }}
          >
            {remove.pending ? 'Deleting…' : 'Delete'}
          </Button>
        </>
      }
    >
      {remove.error && (
        <p role="alert" className="text-caption text-danger-fg">
          {remove.error}
        </p>
      )}
    </Modal>
  );
}

type Dialog = { type: 'form'; item: BrainItem | null } | { type: 'delete'; item: BrainItem };

/** Services, offers or audiences in the Brain: list, add, edit, delete, accept or reject drafts. */
export function BrainItemList({
  kind,
  items,
  canEdit,
  currency,
  locale,
  onSave,
  onDelete,
  onDecideDraft,
}: BrainItemListProps) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const copy = COPY[kind];
  const close = () => {
    setDialog(null);
  };

  return (
    <Card id={`brain-${kind}`} aria-labelledby={`brain-${kind}-title`}>
      <CardHeader
        title={<span id={`brain-${kind}-title`}>{copy.title}</span>}
        description={copy.description}
        actions={
          canEdit && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setDialog({ type: 'form', item: null });
              }}
            >
              Add {copy.singular}
            </Button>
          )
        }
      />
      {items.length === 0 ? (
        <EmptyState
          title={`No ${copy.plural} yet`}
          description={canEdit ? `Add your first ${copy.singular}.` : undefined}
        />
      ) : (
        <ul className="divide-y divide-stroke">
          {items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              kind={kind}
              canEdit={canEdit}
              locale={locale}
              onDecideDraft={onDecideDraft}
              onEdit={() => {
                setDialog({ type: 'form', item });
              }}
              onDelete={() => {
                setDialog({ type: 'delete', item });
              }}
            />
          ))}
        </ul>
      )}
      {dialog?.type === 'form' && (
        <ItemFormDialog
          kind={kind}
          item={dialog.item}
          currency={currency}
          onClose={close}
          onSave={onSave}
        />
      )}
      {dialog?.type === 'delete' && (
        <DeleteDialog kind={kind} item={dialog.item} onClose={close} onDelete={onDelete} />
      )}
    </Card>
  );
}
