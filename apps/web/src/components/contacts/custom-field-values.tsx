'use client';

import { useState, type SubmitEvent } from 'react';
import { usePendingAction, type MaybePromise } from '@/components/brain/use-pending-action';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { formatCalendarDay } from '@/lib/format';
import {
  parseCustomFieldInput,
  type CustomFieldDefinition,
  type CustomFieldValue,
} from './contact-model';

export type CustomFieldValuesProps = {
  definitions: readonly CustomFieldDefinition[];
  values: Readonly<Record<string, CustomFieldValue>>;
  locale: string;
  /** drafts.write (Owner, Admin, Editor). */
  canEdit: boolean;
  /** Saves only the fields that changed, keyed by field ID. */
  onSave: (changes: Record<string, CustomFieldValue>) => MaybePromise;
  /** Link to the business's custom field settings, shown when none exist. */
  settingsHref?: string | undefined;
};

function toText(value: CustomFieldValue | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

function display(
  definition: CustomFieldDefinition,
  value: CustomFieldValue | undefined,
  locale: string,
): string {
  if (value === null || value === undefined || value === '') return '—';
  if (definition.type === 'date' && typeof value === 'string') {
    return formatCalendarDay(value, locale, { dateStyle: 'medium' }) ?? value;
  }
  if (definition.type === 'number' && typeof value === 'number') {
    return new Intl.NumberFormat(locale).format(value);
  }
  return String(value);
}

/**
 * The business's custom fields (decision D13: text, number, date, single choice) on one contact.
 * Read view first; "Edit fields" opens one form for all of them, and Save sends the changed ones.
 */
export function CustomFieldValues({
  definitions,
  values,
  locale,
  canEdit,
  onSave,
  settingsHref,
}: CustomFieldValuesProps) {
  const [editing, setEditing] = useState(false);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const action = usePendingAction();

  if (definitions.length === 0) {
    return (
      <p className="text-body text-fg-subtle">
        This business has no custom fields yet.
        {settingsHref && (
          <>
            {' '}
            <a href={settingsHref} className="font-semibold text-brand hover:underline">
              Set up custom fields
            </a>
          </>
        )}
      </p>
    );
  }

  function startEditing() {
    setTexts(Object.fromEntries(definitions.map((d) => [d.id, toText(values[d.id])])));
    setErrors({});
    action.clearError();
    setEditing(true);
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors: Record<string, string> = {};
    const changes: Record<string, CustomFieldValue> = {};
    for (const definition of definitions) {
      const text = texts[definition.id] ?? '';
      const result = parseCustomFieldInput(definition, text);
      if (!result.ok) {
        nextErrors[definition.id] = result.error;
        continue;
      }
      const before = values[definition.id] ?? null;
      if (result.value !== before) changes[definition.id] = result.value;
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    if (Object.keys(changes).length === 0) {
      setEditing(false);
      return;
    }
    const ok = await action.run(() => onSave(changes));
    if (ok) setEditing(false);
  }

  if (!editing) {
    return (
      <div className="flex flex-col gap-3">
        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[minmax(8rem,auto)_1fr]">
          {definitions.map((definition) => (
            <div key={definition.id} className="contents">
              <dt className="text-small text-fg-muted">{definition.label}</dt>
              <dd className="text-body text-fg">
                {display(definition, values[definition.id], locale)}
              </dd>
            </div>
          ))}
        </dl>
        {canEdit && (
          <div>
            <Button onClick={startEditing}>Edit fields</Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {definitions.map((definition) => {
          const common = {
            label: definition.label,
            disabled: action.pending,
            error: errors[definition.id],
            value: texts[definition.id] ?? '',
          };
          const update = (text: string) => {
            setTexts((current) => ({ ...current, [definition.id]: text }));
          };
          if (definition.type === 'single_choice') {
            return (
              <Select
                key={definition.id}
                {...common}
                onChange={(event) => {
                  update(event.target.value);
                }}
              >
                <option value="">Not set</option>
                {(definition.choices ?? []).map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </Select>
            );
          }
          return (
            <TextField
              key={definition.id}
              {...common}
              type={definition.type === 'date' ? 'date' : 'text'}
              inputMode={definition.type === 'number' ? 'decimal' : undefined}
              onChange={(event) => {
                update(event.target.value);
              }}
            />
          );
        })}
      </div>
      {action.error && (
        <p role="alert" className="text-caption text-danger">
          {action.error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={action.pending}>
          {action.pending ? 'Saving…' : 'Save fields'}
        </Button>
        <Button
          disabled={action.pending}
          onClick={() => {
            setEditing(false);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
