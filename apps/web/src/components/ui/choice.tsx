'use client';

import { type ReactNode, useId } from 'react';
import { cx } from '@/lib/cx';

const labelClass = (disabled: boolean | undefined) =>
  cx(
    'flex min-w-0 items-start gap-3 rounded-md p-2',
    disabled ? 'cursor-not-allowed text-fg-subtle' : 'cursor-pointer hover:bg-surface-subtle',
  );
const inputClass = 'mt-0.5 size-4 shrink-0 accent-brand disabled:opacity-50';

export type CheckboxProps = {
  label: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean | undefined;
};

export function Checkbox({ label, description, checked, onChange, disabled }: CheckboxProps) {
  return (
    <label className={labelClass(disabled)}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
        className={inputClass}
      />
      <ChoiceText label={label} description={description} />
    </label>
  );
}

function ChoiceText({ label, description }: { label: ReactNode; description?: ReactNode }) {
  return (
    <span className="min-w-0 flex-1 text-body">
      {label}
      {description !== undefined && (
        <span className="block text-caption text-fg-subtle">{description}</span>
      )}
    </span>
  );
}

export type RadioOption<T extends string> = {
  value: T;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean | undefined;
};

export type RadioGroupProps<T extends string> = {
  legend: ReactNode;
  options: readonly RadioOption<T>[];
  /** Null while nothing is chosen. */
  value: T | null;
  onChange: (value: T) => void;
  hint?: ReactNode;
  error?: ReactNode;
  disabled?: boolean | undefined;
  /** Side by side when there is room. */
  inline?: boolean | undefined;
};

/** One choice of a few, as native radio buttons in a fieldset. The error replaces the hint. */
export function RadioGroup<T extends string>({
  legend,
  options,
  value,
  onChange,
  hint,
  error,
  disabled,
  inline,
}: RadioGroupProps<T>) {
  const name = useId();
  return (
    <ChoiceFieldset legend={legend} hint={hint} error={error}>
      <div className={cx('flex', inline ? 'flex-wrap gap-x-4' : 'flex-col')}>
        {options.map((option) => (
          <label key={option.value} className={labelClass(disabled || option.disabled)}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={disabled || option.disabled}
              onChange={() => {
                onChange(option.value);
              }}
              className={inputClass}
            />
            <ChoiceText label={option.label} description={option.description} />
          </label>
        ))}
      </div>
    </ChoiceFieldset>
  );
}

/** The legend, hint and error of a group of controls. */
export function ChoiceFieldset({
  legend,
  hint,
  error,
  children,
}: {
  legend: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
}) {
  const messageId = useId();
  const message = error ?? hint;
  return (
    <fieldset
      className="flex min-w-0 flex-col gap-1"
      aria-describedby={message === undefined ? undefined : messageId}
    >
      <legend className="mb-1 text-body font-semibold text-fg">{legend}</legend>
      {children}
      {message !== undefined && (
        <p
          id={messageId}
          className={cx('text-caption', error === undefined ? 'text-fg-subtle' : 'text-danger')}
        >
          {message}
        </p>
      )}
    </fieldset>
  );
}
