'use client';

import { useRef, useState, type SubmitEvent } from 'react';
import { usePendingAction, type MaybePromise } from '@/components/brain/use-pending-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { TextAreaField } from '@/components/ui/text-area-field';
import { TextField } from '@/components/ui/text-field';
import {
  CUSTOM_FIELD_TYPE_LABELS,
  MAX_CUSTOM_FIELDS,
  validateCustomFieldDefinition,
  validateCustomFieldEdit,
  type CustomFieldDefinition,
  type CustomFieldEdit,
  type CustomFieldEditErrors,
  type CustomFieldDefinitionErrors,
  type CustomFieldType,
} from './contact-model';

export type CustomFieldSettingsProps = {
  definitions: readonly CustomFieldDefinition[];
  /** business.settings (Owner, Admin). Others see the list only. */
  canManage: boolean;
  onCreate: (definition: Omit<CustomFieldDefinition, 'id'>) => MaybePromise;
  onDelete: (id: string) => MaybePromise;
  /** Rename the field, or rename, add and remove its choices (single choice). */
  onUpdate?: ((id: string, edit: CustomFieldEdit) => MaybePromise) | undefined;
  /** Move a field one place up or down in the display order. */
  onMove?: ((id: string, direction: 'up' | 'down') => MaybePromise) | undefined;
};

type ChoiceDraft = { key: number; originalIndex: number | null; label: string };

const MAX_CHOICES = 50;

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
  onUpdate,
  onMove,
}: CustomFieldSettingsProps) {
  const [label, setLabel] = useState('');
  const [type, setType] = useState<CustomFieldType>('text');
  const [choicesText, setChoicesText] = useState('');
  const [errors, setErrors] = useState<CustomFieldDefinitionErrors>({});
  const action = usePendingAction();
  const edit = usePendingAction();
  const [editing, setEditing] = useState<CustomFieldDefinition | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editChoices, setEditChoices] = useState<ChoiceDraft[]>([]);
  const [editErrors, setEditErrors] = useState<CustomFieldEditErrors>({});
  const nextKey = useRef(0);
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

  function startEditing(definition: CustomFieldDefinition) {
    edit.clearError();
    setEditErrors({});
    setEditLabel(definition.label);
    setEditChoices(
      (definition.choices ?? []).map((label, index) => ({
        key: nextKey.current++,
        originalIndex: index,
        label,
      })),
    );
    setEditing(definition);
  }

  async function handleEdit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editing === null || !onUpdate) return;
    const result = validateCustomFieldEdit(
      {
        label: editLabel,
        type: editing.type,
        choices: editChoices.map(({ originalIndex, label }) => ({ originalIndex, label })),
      },
      editing.id,
      definitions,
    );
    if (!result.ok) {
      setEditErrors(result.errors);
      return;
    }
    setEditErrors({});
    const id = editing.id;
    const ok = await edit.run(() => onUpdate(id, result.value));
    if (ok) setEditing(null);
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
          {definitions.map((definition, index) => (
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
                <div className="flex flex-wrap gap-1">
                  {onMove && (
                    <>
                      <Button
                        size="sm"
                        variant="subtle"
                        aria-label={`Move ${definition.label} up`}
                        disabled={action.pending || index === 0}
                        onClick={() => {
                          void action.run(() => onMove(definition.id, 'up'));
                        }}
                      >
                        Up
                      </Button>
                      <Button
                        size="sm"
                        variant="subtle"
                        aria-label={`Move ${definition.label} down`}
                        disabled={action.pending || index === definitions.length - 1}
                        onClick={() => {
                          void action.run(() => onMove(definition.id, 'down'));
                        }}
                      >
                        Down
                      </Button>
                    </>
                  )}
                  {onUpdate && (
                    <Button
                      size="sm"
                      variant="subtle"
                      aria-label={`Edit ${definition.label}`}
                      disabled={action.pending}
                      onClick={() => {
                        startEditing(definition);
                      }}
                    >
                      Edit
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="subtle"
                    aria-label={`Delete ${definition.label}`}
                    disabled={action.pending}
                    onClick={() => {
                      void action.run(() => onDelete(definition.id));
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

      <Modal
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open && !edit.pending) setEditing(null);
        }}
        title={editing ? `Edit “${editing.label}”` : 'Edit field'}
        description={
          editing?.type === 'single_choice'
            ? 'The type stays the same. Renaming a choice keeps it on every contact that has it.'
            : 'The type stays the same.'
        }
        closeOnBackdropClick={false}
      >
        <form
          aria-label="Edit custom field"
          onSubmit={(event) => void handleEdit(event)}
          className="flex flex-col gap-3"
        >
          <TextField
            label="Field name"
            value={editLabel}
            disabled={edit.pending}
            error={editErrors.label}
            onChange={(event) => {
              setEditLabel(event.target.value);
            }}
          />
          {editing?.type === 'single_choice' && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-small font-semibold text-fg">Choices</legend>
              {editChoices.map((choice, index) => (
                <div key={choice.key} className="flex items-end gap-2">
                  <TextField
                    className="min-w-0 flex-1"
                    label={`Choice ${index + 1}`}
                    value={choice.label}
                    disabled={edit.pending}
                    onChange={(event) => {
                      const label = event.target.value;
                      setEditChoices((current) =>
                        current.map((item) =>
                          item.key === choice.key ? { ...item, label } : item,
                        ),
                      );
                    }}
                  />
                  <Button
                    size="sm"
                    variant="subtle"
                    aria-label={`Remove choice ${index + 1}`}
                    disabled={edit.pending || editChoices.length <= 1}
                    onClick={() => {
                      setEditChoices((current) =>
                        current.filter((item) => item.key !== choice.key),
                      );
                    }}
                  >
                    Remove
                  </Button>
                </div>
              ))}
              {editErrors.choices && (
                <p role="alert" className="text-caption text-danger">
                  {editErrors.choices}
                </p>
              )}
              <div>
                <Button
                  size="sm"
                  disabled={edit.pending || editChoices.length >= MAX_CHOICES}
                  onClick={() => {
                    setEditChoices((current) => [
                      ...current,
                      { key: nextKey.current++, originalIndex: null, label: '' },
                    ]);
                  }}
                >
                  Add choice
                </Button>
              </div>
            </fieldset>
          )}
          {edit.error && (
            <p role="alert" className="text-caption text-danger">
              {edit.error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              disabled={edit.pending}
              onClick={() => {
                setEditing(null);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={edit.pending}>
              {edit.pending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
