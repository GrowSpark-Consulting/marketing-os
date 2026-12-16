import { type ComponentPropsWithRef, type ReactNode } from 'react';
import { cx } from '@/lib/cx';
import { Field, controlClassName, useField } from './field';

export type TextFieldProps = Omit<ComponentPropsWithRef<'input'>, 'children'> & {
  label: ReactNode;
  /** Help text under the field. Hidden while an error is shown. */
  hint?: ReactNode;
  /** Error message; marks the input invalid for assistive technology. */
  error?: ReactNode;
};

/** Labelled text input with hint and error text wired up through aria-describedby. */
export function TextField({
  label,
  hint,
  error,
  id,
  className,
  required,
  ...props
}: TextFieldProps) {
  const field = useField({ id, hint, error });

  return (
    <Field label={label} required={required} className={className} {...field}>
      <input
        id={field.controlId}
        required={required}
        aria-invalid={field.hasError || undefined}
        aria-describedby={field.messageId}
        className={cx(controlClassName(field.hasError), 'px-2.5 placeholder:text-fg-subtle')}
        {...props}
      />
    </Field>
  );
}
