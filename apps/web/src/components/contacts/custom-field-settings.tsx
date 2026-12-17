'use client';

import { useState, type SubmitEvent } from 'react';
import { usePendingAction, type MaybePromise } from '@/components/brain/use-pending-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { TextAreaField } from '@/components/ui/text-area-field';
import { TextField } from '@/components/ui/text-field';
import {
  CUSTOM_FIELD_TYPE_LABELS,
  MAX_CUSTOM_FIELDS,
  validateCustomFieldDefinition,
  type CustomFieldDefinition,
  type CustomFieldDefinitionErrors,
  type CustomFieldType,
} from './contact-model';

export type CustomFieldSettingsProps = {
  definitions: readonly CustomFieldDefinition[];
  /** business.settings (Owner, Admin). Others see the list only. */
  canManage: boolean;
  onCreate: (definition: Omit<CustomFieldDefinition, 'id'>) => MaybePromise;
  onDelete: (id: string) => MaybePromise;
};

const TYPES = Object.keys(CUSTOM_FIELD_TYPE_LABELS) as CustomFieldType[];

/**
 * The business's custom contact fields (decision D13): text, number, date or single choice, up
 * to 50. Adding is refused in the browser at the limit too, but the server's answer is what
 * counts. The list shown is the parent's, so nothing appears before the server confirms.
 */
export function CustomFieldSettings({
  definitions,
  canManage,
  onCreate,
  onDelete,
}: CustomFieldSettingsProps) {
  const [label, setLabel] = useState('');
  const [type, setType] = useState<CustomFieldType>('text');
  const [choicesText, setChoicesText] = useState('');
  const [errors, setErrors] = useState<CustomFieldDefinitionErrors>({});
  const action = usePendingAction();
  const atLimit = definitions.length >= MAX_CUSTOM_FIELDS;

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (atLimit) return;
    const result = validateCustomFieldDefinition({ label, type, choicesText }, definitions);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    const ok = await action.run(() => onCreate(result.value));
    if (ok) {
      setLabel('');
      setChoicesText('');
      setType('text');
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-small text-fg-muted">
        {definitions.length} of {MAX_CUSTOM_FIELDS} custom fields used.
      </p>

      {definitions.length === 0 ? (
        <p className="text-body text-fg-subtle">No custom fields yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-stroke rounded-md border border-stroke">
          {definitions.map((definition) => (
            <li
              key={definition.id}
              aria-label={definition.label}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
            >
              <div className="min-w-0">
                <span className="text-body font-semibold text-fg">{definition.label}</span>
                <Badge className="ms-2">{CUSTOM_FIELD_TYPE_LABELS[definition.type]}</Badge>
                {definition.choices && definition.choices.length > 0 && (
                  <span className="block text-caption text-fg-subtle">
                    {definition.choices.join(', ')}
                  </span>
                )}
              </div>
              {canManage && (
                <Button
                  size="sm"
                  variant="subtle"
                  disabled={action.pending}
                  onClick={() => {
                    void action.run(() => onDelete(definition.id));
                  }}
                >
                  Delete
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canManage &&
        (atLimit ? (
          <p className="text-body text-fg-subtle">
            You have reached the limit of {MAX_CUSTOM_FIELDS} custom fields. Delete one to add
            another.
          </p>
        ) : (
          <form
            onSubmit={(event) => void handleSubmit(event)}
            aria-label="Add a custom field"
            className="grid gap-3 sm:grid-cols-2"
          >
            <TextField
              label="Field name"
              value={label}
              disabled={action.pending}
              error={errors.label}
              onChange={(event) => {
                setLabel(event.target.value);
              }}
            />
            <Select
              label="Type"
              value={type}
              disabled={action.pending}
              onChange={(event) => {
                setType(event.target.value as CustomFieldType);
              }}
            >
              {TYPES.map((option) => (
                <option key={option} value={option}>
                  {CUSTOM_FIELD_TYPE_LABELS[option]}
                </option>
              ))}
            </Select>
            {type === 'single_choice' && (
              <TextAreaField
                className="sm:col-span-2"
                label="Choices"
                hint="One per line."
                value={choicesText}
                disabled={action.pending}
                error={errors.choices}
                onChange={(event) => {
                  setChoicesText(event.target.value);
                }}
              />
            )}
            <div className="sm:col-span-2">
              <Button type="submit" variant="primary" disabled={action.pending}>
                {action.pending ? 'Saving…' : 'Add field'}
              </Button>
            </div>
          </form>
        ))}

      {action.error && (
        <p role="alert" className="text-caption text-danger">
          {action.error}
        </p>
      )}
    </div>
  );
}
