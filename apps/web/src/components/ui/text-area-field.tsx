import { type ComponentPropsWithRef, type ReactNode } from 'react';
import { cx } from '@/lib/cx';
import { Field, controlClassName, useField } from './field';

export type TextAreaFieldProps = Omit<ComponentPropsWithRef<'textarea'>, 'children'> & {
  label: ReactNode;
  /** Help text under the field. Hidden while an error is shown. */
  hint?: ReactNode;
  /** Error message; marks the text area invalid for assistive technology. */
  error?: ReactNode;
};

/** Labelled multi-line text input, the TextField counterpart for long text. */
export function TextAreaField({
  label,
  hint,
  error,
  id,
  className,
  required,
  rows = 3,
  ...props
}: TextAreaFieldProps) {
  const field = useField({ id, hint, error });

  return (
    <Field label={label} required={required} className={className} {...field}>
      <textarea
        id={field.controlId}
        required={required}
        rows={rows}
        aria-invalid={field.hasError || undefined}
        aria-describedby={field.messageId}
        className={cx(
          controlClassName(field.hasError, { multiline: true }),
          'px-2.5 placeholder:text-fg-subtle',
        )}
        {...props}
      />
    </Field>
  );
}
