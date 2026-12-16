import { type ComponentPropsWithRef, type ReactNode } from 'react';
import { cx } from '@/lib/cx';
import { Field, controlClassName, useField } from './field';
import { ChevronDownIcon } from './icons';

export type SelectProps = Omit<ComponentPropsWithRef<'select'>, 'multiple'> & {
  label: ReactNode;
  /** Help text under the field. Hidden while an error is shown. */
  hint?: ReactNode;
  /** Error message; marks the select invalid for assistive technology. */
  error?: ReactNode;
  /**
   * Text of an empty first option ("Choose a role"). It is shown while the value is "",
   * so pass value="" (controlled) or defaultValue="" (uncontrolled) to start on it.
   */
  placeholder?: string;
  /** <option> and <optgroup> elements. */
  children: ReactNode;
};

/**
 * Labelled native select: keyboard, screen-reader and mobile pickers work as the platform
 * intends. Use it controlled (value + onChange) or uncontrolled (defaultValue).
 */
export function Select({
  label,
  hint,
  error,
  placeholder,
  id,
  className,
  required,
  children,
  ...props
}: SelectProps) {
  const field = useField({ id, hint, error });

  return (
    <Field label={label} required={required} className={className} {...field}>
      <div className="relative">
        <select
          id={field.controlId}
          required={required}
          aria-invalid={field.hasError || undefined}
          aria-describedby={field.messageId}
          className={cx(controlClassName(field.hasError), 'appearance-none ps-2.5 pe-8')}
          {...props}
        >
          {placeholder !== undefined && (
            <option value="" disabled>
              {placeholder}
            </option>
          )}
          {children}
        </select>
        <ChevronDownIcon className="pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-fg-subtle" />
      </div>
    </Field>
  );
}
