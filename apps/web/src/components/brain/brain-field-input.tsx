'use client';

/**
 * How each Brain field type is shown and edited (the contract's BRAIN_FIELD_TYPES). The row
 * (brain-field-row.tsx) owns the edit/save flow; this file only turns a value into something to
 * read, and an edit into a value.
 */
import { useId } from 'react';
import { Badge } from '@/components/ui/badge';
import { Chip, ChipGroup } from '@/components/ui/chip';
import { Select } from '@/components/ui/select';
import { TextAreaField } from '@/components/ui/text-area-field';
import { TextField } from '@/components/ui/text-field';
import {
  isBlankValue,
  isOpeningHours,
  WEEKDAYS,
  type BrainField,
  type BrainValue,
  type OpeningHoursValue,
  type Weekday,
} from './brain-model';

const WEEKDAY_LABELS: Record<Weekday, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

/** Kinds edited as one entry per line. */
const LINE_KINDS = new Set<BrainField['kind']>(['list', 'colors']);

function choiceLabel(field: BrainField, value: string): string {
  return field.options?.find((option) => option.value === value)?.label ?? value;
}

function hoursLine(day: OpeningHoursValue['days'][number]): string {
  if (day.closed) return 'Closed';
  return `${day.opens ?? ''}–${day.closes ?? ''}`;
}

/** The value as one line of text (AI draft badge, confirm card, summaries). */
export function formatBrainValue(field: BrainField, value: BrainValue): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return field.kind === 'choice' ? choiceLabel(field, value) : value;
  if (isOpeningHours(value)) {
    const days = value.days.map((day) => `${WEEKDAY_LABELS[day.day]} ${hoursLine(day)}`);
    return [...days, ...(value.note ? [value.note] : [])].join('; ');
  }
  return value
    .map((entry) => (field.kind === 'multiChoice' ? choiceLabel(field, entry) : entry))
    .join(', ');
}

/** The accepted value, read-only. */
export function BrainValueView({ field, value }: { field: BrainField; value: BrainValue | null }) {
  if (value === null || isBlankValue(value)) {
    return <p className="text-body text-fg-subtle">Not filled in</p>;
  }
  if (typeof value === 'boolean') {
    return <p className="text-body text-fg">{value ? 'Yes' : 'No'}</p>;
  }
  if (typeof value === 'string') {
    return (
      <p className="text-body whitespace-pre-wrap break-words text-fg">
        {field.kind === 'choice' ? choiceLabel(field, value) : value}
      </p>
    );
  }
  if (isOpeningHours(value)) {
    return (
      <div className="flex flex-col gap-1">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-body">
          {value.days.map((day) => (
            <div key={day.day} className="contents">
              <dt className="text-fg-muted">{WEEKDAY_LABELS[day.day]}</dt>
              <dd className="text-fg">{hoursLine(day)}</dd>
            </div>
          ))}
        </dl>
        {value.note && <p className="text-caption text-fg-subtle">{value.note}</p>}
      </div>
    );
  }
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Values">
      {value.map((entry, index) => (
        // Entries may repeat ("Chennai" twice), so the position is part of the key.
        <li key={`${String(index)}-${entry}`}>
          <Badge>
            {field.kind === 'colors' && (
              <span
                aria-hidden
                className="me-1 inline-block size-3 rounded-full border border-stroke"
                style={{ backgroundColor: entry }}
              />
            )}
            {field.kind === 'multiChoice' ? choiceLabel(field, entry) : entry}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

// ---- Editing ------------------------------------------------------------------------------------

/** What the edit form holds while the user types: text for most kinds, structured for the rest. */
export type BrainEditValue =
  | { kind: 'text'; text: string }
  | { kind: 'choices'; values: readonly string[] }
  | { kind: 'hours'; value: OpeningHoursValue };

const EMPTY_HOURS: OpeningHoursValue = {
  days: WEEKDAYS.map((day) => ({ day, closed: false, opens: '09:00', closes: '18:00' })),
  note: null,
};

export function toEditValue(field: BrainField, value: BrainValue | null): BrainEditValue {
  if (field.kind === 'openingHours') {
    return { kind: 'hours', value: value !== null && isOpeningHours(value) ? value : EMPTY_HOURS };
  }
  if (field.kind === 'multiChoice') {
    return { kind: 'choices', values: Array.isArray(value) ? (value as readonly string[]) : [] };
  }
  if (value === null || typeof value === 'boolean' || isOpeningHours(value)) {
    return { kind: 'text', text: '' };
  }
  return { kind: 'text', text: typeof value === 'string' ? value : value.join('\n') };
}

/** The edit as a field value. Lines and choices are trimmed; empty lines are dropped. */
export function fromEditValue(field: BrainField, edit: BrainEditValue): BrainValue {
  if (edit.kind === 'hours') return edit.value;
  if (edit.kind === 'choices') return edit.values;
  if (LINE_KINDS.has(field.kind)) {
    return edit.text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
  }
  return edit.text.trim();
}

const TEXT_INPUT_TYPE: Partial<Record<BrainField['kind'], 'url' | 'tel' | 'email'>> = {
  url: 'url',
  phone: 'tel',
  email: 'email',
};

const KIND_HINT: Partial<Record<BrainField['kind'], string>> = {
  list: 'One per line.',
  colors: 'One colour per line, as #rrggbb (for example #1f6feb).',
  phone: 'With the country code, for example +91 98765 43210.',
};

export type BrainFieldInputProps = {
  field: BrainField;
  edit: BrainEditValue;
  onChange: (edit: BrainEditValue) => void;
  error?: string | undefined;
  disabled: boolean;
};

/** The control for one field type. */
export function BrainFieldInput({ field, edit, onChange, error, disabled }: BrainFieldInputProps) {
  const hint = KIND_HINT[field.kind] ?? field.hint;

  if (edit.kind === 'hours') {
    return (
      <OpeningHoursInput
        label={field.label}
        value={edit.value}
        error={error}
        disabled={disabled}
        onChange={(value) => {
          onChange({ kind: 'hours', value });
        }}
      />
    );
  }

  if (edit.kind === 'choices') {
    const max = field.maxItems;
    const atMax = max !== undefined && edit.values.length >= max;
    return (
      <fieldset className="flex flex-col gap-1.5" disabled={disabled}>
        <legend className="text-body font-medium text-fg">{field.label}</legend>
        {max !== undefined && (
          <p className="text-caption text-fg-subtle">Choose up to {String(max)}.</p>
        )}
        <ChipGroup label={field.label}>
          {(field.options ?? []).map((option) => {
            const selected = edit.values.includes(option.value);
            return (
              <Chip
                key={option.value}
                label={option.label}
                selected={selected}
                disabled={disabled || (!selected && atMax)}
                onSelectedChange={(next) => {
                  onChange({
                    kind: 'choices',
                    values: next
                      ? [...edit.values, option.value]
                      : edit.values.filter((value) => value !== option.value),
                  });
                }}
              />
            );
          })}
        </ChipGroup>
        {error && <p className="text-caption text-danger-fg">{error}</p>}
      </fieldset>
    );
  }

  const textProps = {
    label: field.label,
    hint,
    error,
    value: edit.text,
    disabled,
    onChange: (event: { target: { value: string } }) => {
      onChange({ kind: 'text', text: event.target.value });
    },
  };

  if (field.kind === 'choice') {
    return (
      <Select {...textProps} placeholder="Choose one">
        {(field.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    );
  }
  if (field.kind === 'longText' || LINE_KINDS.has(field.kind)) {
    return <TextAreaField {...textProps} rows={field.kind === 'longText' ? 3 : 4} />;
  }
  return <TextField {...textProps} type={TEXT_INPUT_TYPE[field.kind] ?? 'text'} />;
}

function OpeningHoursInput({
  label,
  value,
  error,
  disabled,
  onChange,
}: {
  label: string;
  value: OpeningHoursValue;
  error?: string | undefined;
  disabled: boolean;
  onChange: (value: OpeningHoursValue) => void;
}) {
  const noteId = useId();
  const setDay = (day: Weekday, change: Partial<OpeningHoursValue['days'][number]>) => {
    onChange({
      ...value,
      days: value.days.map((entry) => (entry.day === day ? { ...entry, ...change } : entry)),
    });
  };
  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="text-body font-medium text-fg">{label}</legend>
      <ul className="flex flex-col gap-2">
        {value.days.map((day) => (
          <li
            key={day.day}
            className="grid grid-cols-[6.5rem_1fr] items-center gap-2 sm:grid-cols-[6.5rem_auto_1fr_1fr]"
          >
            <span className="text-body text-fg">{WEEKDAY_LABELS[day.day]}</span>
            <label className="flex items-center gap-1.5 text-body text-fg">
              <input
                type="checkbox"
                checked={day.closed}
                onChange={(event) => {
                  const closed = event.target.checked;
                  setDay(day.day, {
                    closed,
                    opens: closed ? null : (day.opens ?? '09:00'),
                    closes: closed ? null : (day.closes ?? '18:00'),
                  });
                }}
              />
              Closed
            </label>
            {!day.closed && (
              <>
                <TextField
                  label={`${WEEKDAY_LABELS[day.day]} opens`}
                  type="time"
                  value={day.opens ?? ''}
                  onChange={(event) => {
                    setDay(day.day, {
                      opens: event.target.value === '' ? null : event.target.value,
                    });
                  }}
                />
                <TextField
                  label={`${WEEKDAY_LABELS[day.day]} closes`}
                  type="time"
                  value={day.closes ?? ''}
                  onChange={(event) => {
                    setDay(day.day, {
                      closes: event.target.value === '' ? null : event.target.value,
                    });
                  }}
                />
              </>
            )}
          </li>
        ))}
      </ul>
      <TextField
        id={noteId}
        label="Note"
        hint="Optional, for example “Closed on public holidays”."
        value={value.note ?? ''}
        onChange={(event) => {
          onChange({
            ...value,
            note: event.target.value.trim() === '' ? null : event.target.value,
          });
        }}
      />
      {error && <p className="text-caption text-danger-fg">{error}</p>}
    </fieldset>
  );
}
