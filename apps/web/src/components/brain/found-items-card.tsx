'use client';

import { useId, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { CheckIcon, InfoIcon } from '@/components/ui/icons';
import { TextAreaField } from '@/components/ui/text-area-field';
import { TextField } from '@/components/ui/text-field';
import { usePendingAction } from './use-pending-action';

/**
 * Items found in a brochure or on the website, for the confirm card (Week 2, day 9). UI types,
 * not the API shape: Dev A's contract (contract-requests/brain-ai-and-brochure.md, items 15–19)
 * decides the groups and item fields, and one adapter maps them here.
 */
export type FoundItemConfidence = 'high' | 'low';

export type FoundItem = {
  id: string;
  /** What the value is ("Phone", "Description"). */
  label: string;
  value: string;
  /** Low: the reader was not sure, so the card shows "Please check". */
  confidence: FoundItemConfidence;
  /** Long text: edited in a text area. */
  multiline?: boolean | undefined;
  /**
   * False: shown as text, tick only (a choice, a yes/no from the website, a new service). The
   * value cannot be edited here; it can be changed in the Brain after saving. Default true.
   */
  editable?: boolean | undefined;
  /**
   * The value already accepted in the Brain for this field, if any. It is shown beside the found
   * value, and the item starts unticked, so an accepted value is only replaced when the user
   * chooses (found values are drafts and never overwrite accepted ones on their own).
   */
  accepted?: string | undefined;
};

export type FoundItemGroup = { id: string; title: string; items: readonly FoundItem[] };

export type ConfirmedFoundItem = { id: string; value: string; edited: boolean };

export type FoundItemsCardProps = {
  /** "Found in brochure.pdf", "Found on smiledental.in". */
  title: string;
  /**
   * Read once when the card mounts (the ticks and edits then belong to the user). Give the card a
   * `key` per scan or brochure so a new result starts a fresh card.
   */
  groups: readonly FoundItemGroup[];
  /** `drafts.write`. Hiding controls is not the security check (rule 11). */
  canEdit: boolean;
  /**
   * Saves the ticked items (with edited values) to the Brain. The only call that saves anything:
   * found items are never saved on upload or extraction. Throw to show a failure; it can be retried.
   */
  onConfirm: (items: ConfirmedFoundItem[]) => Promise<void>;
};

type ItemState = { selected: boolean; value: string };

/** High-confidence items with nothing accepted yet start ticked; the rest wait for the user. */
const startsTicked = (item: FoundItem) => item.confidence === 'high' && item.accepted === undefined;

const plural = (count: number) => `${String(count)} ${count === 1 ? 'item' : 'items'}`;

/**
 * The confirm card: found items grouped, each with a tick and an editable value, "Please check" on
 * unsure items, and nothing saved until the user clicks Save. Unsure items, and items whose field
 * already has an accepted value, start unticked, so neither an unsure value nor a replacement of
 * an accepted value is saved unless the user chooses it.
 */
export function FoundItemsCard({ title, groups, canEdit, onConfirm }: FoundItemsCardProps) {
  const [items, setItems] = useState<Record<string, ItemState>>(() =>
    Object.fromEntries(
      groups.flatMap((group) =>
        group.items.map((item) => [item.id, { selected: startsTicked(item), value: item.value }]),
      ),
    ),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [savedCount, setSavedCount] = useState<number | null>(null);
  const confirm = usePendingAction();

  const all = groups.flatMap((group) => group.items);
  const stateOf = (item: FoundItem): ItemState =>
    items[item.id] ?? { selected: false, value: item.value };
  const selected = all.filter((item) => stateOf(item).selected);
  const locked = !canEdit || confirm.pending || savedCount !== null;

  function update(id: string, change: Partial<ItemState>) {
    setItems((current) => {
      const previous = current[id];
      return previous ? { ...current, [id]: { ...previous, ...change } } : current;
    });
    setErrors((current) =>
      id in current
        ? Object.fromEntries(Object.entries(current).filter(([key]) => key !== id))
        : current,
    );
  }

  function handleConfirm() {
    const missing = Object.fromEntries(
      selected
        .filter((item) => stateOf(item).value.trim() === '')
        .map((item) => [item.id, 'Enter a value, or untick this item.']),
    );
    setErrors(missing);
    if (Object.keys(missing).length > 0) return;

    const payload = selected.map((item) => {
      const value = stateOf(item).value.trim();
      return { id: item.id, value, edited: value !== item.value };
    });
    void confirm
      .run(() => onConfirm(payload))
      .then((done) => {
        if (done) setSavedCount(payload.length);
      });
  }

  if (all.length === 0) {
    return (
      <Card>
        <CardHeader title={title} />
        <EmptyState
          title="Nothing to add was found"
          description="You can fill in your Brain by hand, or try another file."
        />
      </Card>
    );
  }

  return (
    <Card className="flex flex-col gap-4">
      <CardHeader
        className="mb-0"
        title={title}
        description="Tick what to keep and fix anything that is wrong."
      />
      <p className="flex items-start gap-2 text-body text-fg-subtle">
        <InfoIcon className="mt-0.5 shrink-0" aria-hidden="true" />
        {canEdit
          ? 'Nothing is saved to your Brain until you confirm.'
          : 'You can review what was found. Ask an Owner, Admin or Editor to save it.'}
      </p>

      {groups
        .filter((group) => group.items.length > 0)
        .map((group) => (
          <Group
            key={group.id}
            group={group}
            stateOf={stateOf}
            errors={errors}
            locked={locked}
            onChange={update}
          />
        ))}

      {confirm.error && (
        <p role="alert" className="text-caption text-danger-fg">
          {confirm.error}
        </p>
      )}

      {savedCount !== null ? (
        <p role="status" className="flex items-center gap-2 text-body text-fg">
          <CheckIcon className="shrink-0 text-success" />
          Saved {plural(savedCount)} to your Brain.
        </p>
      ) : (
        canEdit && (
          <div className="flex flex-wrap items-center justify-end gap-3">
            <span className="text-caption text-fg-muted">
              {String(selected.length)} of {plural(all.length)} ticked
            </span>
            <Button
              disabled={confirm.pending || selected.length === 0}
              aria-busy={confirm.pending || undefined}
              onClick={handleConfirm}
            >
              {confirm.pending
                ? 'Saving…'
                : selected.length === 0
                  ? 'Save to Brain'
                  : `Save ${plural(selected.length)} to Brain`}
            </Button>
          </div>
        )
      )}
    </Card>
  );
}

function Group({
  group,
  stateOf,
  errors,
  locked,
  onChange,
}: {
  group: FoundItemGroup;
  stateOf: (item: FoundItem) => ItemState;
  errors: Record<string, string>;
  locked: boolean;
  onChange: (id: string, change: Partial<ItemState>) => void;
}) {
  const titleId = useId();
  return (
    <section role="group" aria-labelledby={titleId} className="flex flex-col gap-1">
      <h3 id={titleId} className="text-body font-semibold text-fg">
        {group.title}
      </h3>
      <ul className="divide-y divide-stroke">
        {group.items.map((item) => (
          <ItemRow
            key={item.id}
            item={item}
            state={stateOf(item)}
            error={errors[item.id]}
            locked={locked}
            onChange={(change) => {
              onChange(item.id, change);
            }}
          />
        ))}
      </ul>
    </section>
  );
}

function ItemRow({
  item,
  state,
  error,
  locked,
  onChange,
}: {
  item: FoundItem;
  state: ItemState;
  error: string | undefined;
  locked: boolean;
  onChange: (change: Partial<ItemState>) => void;
}) {
  const labelId = useId();
  const unsure = item.confidence === 'low';
  const replaces = item.accepted !== undefined;
  const fieldProps = {
    label: item.label,
    value: state.value,
    disabled: locked,
    error,
    hint: unsure
      ? 'We were not sure about this. Check it before you save.'
      : replaces
        ? 'Tick it to replace what is in your Brain now.'
        : undefined,
    // Editing a value means the user wants it: tick it.
    onChange: (event: { target: { value: string } }) => {
      onChange({ value: event.target.value, selected: true });
    },
  };

  return (
    <li aria-labelledby={labelId} className="flex items-start gap-3 py-3">
      <input
        type="checkbox"
        checked={state.selected}
        disabled={locked}
        aria-label={`Include ${item.label}`}
        onChange={(event) => {
          onChange({ selected: event.target.checked });
        }}
        className="mt-1 size-4 shrink-0 accent-brand disabled:opacity-50"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span id={labelId} className="sr-only">
            {item.label}
          </span>
          {unsure && <Badge tone="warning">Please check</Badge>}
          {replaces && <Badge>Already in your Brain</Badge>}
        </div>
        {replaces && (
          <p className="text-caption break-words text-fg-muted">
            In your Brain now: <span className="text-fg">{item.accepted}</span>
          </p>
        )}
        {item.editable === false ? (
          <div className="flex flex-col gap-0.5">
            <span className="text-body font-medium text-fg">{item.label}</span>
            <p className="text-body whitespace-pre-wrap break-words text-fg">{item.value}</p>
            {fieldProps.hint && <p className="text-caption text-fg-subtle">{fieldProps.hint}</p>}
          </div>
        ) : item.multiline ? (
          <TextAreaField {...fieldProps} />
        ) : (
          <TextField {...fieldProps} />
        )}
      </div>
    </li>
  );
}
