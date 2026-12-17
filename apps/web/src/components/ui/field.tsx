import { type ReactNode, useId } from 'react';
import { cx } from '@/lib/cx';

/**
 * Shared label / hint / error wiring for form controls (TextField, Select).
 * Not exported from the UI index: screens use the concrete controls.
 */

function isPresent(node: ReactNode): boolean {
  return node !== undefined && node !== null && node !== false && node !== '';
}

export type FieldState = {
  controlId: string;
  /** Set only when a hint or error is shown; pass to aria-describedby. */
  messageId: string | undefined;
  message: ReactNode;
  hasError: boolean;
};

/** Ids and error state for one form control. The error replaces the hint while it is shown. */
export function useField({
  id,
  hint,
  error,
}: {
  id: string | undefined;
  hint: ReactNode;
  error: ReactNode;
}): FieldState {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const hasError = isPresent(error);
  const message = hasError ? error : hint;
  return {
    controlId,
    messageId: isPresent(message) ? `${controlId}-message` : undefined,
    message,
    hasError,
  };
}

/**
 * Border, focus and disabled styles shared by text inputs, text areas and selects. `multiline`
 * swaps the fixed 32px height for a resizable text-area height.
 * Figma "Input" (32px high; Rest, Focus, Filled, Error, Disabled): padding 6×10, radius 4,
 * color/border edge, color/error when invalid, color/bg when disabled. color/border alone is
 * 1.5:1 on white, so the bottom edge uses color/text2 (Fluent's own input pattern) to give the
 * 3:1 that WCAG 1.4.11 needs to see the field.
 */
export function controlClassName(hasError: boolean, { multiline = false } = {}): string {
  return cx(
    multiline ? 'min-h-20 resize-y py-1.5' : 'h-8',
    'w-full rounded-md border bg-surface text-body text-fg transition-colors duration-100',
    'hover:border-stroke-hover focus-visible:outline-1 focus-visible:outline-offset-0',
    'disabled:cursor-not-allowed disabled:border-stroke disabled:bg-canvas disabled:text-fg-disabled',
    hasError
      ? 'border-danger focus-visible:border-danger focus-visible:outline-danger'
      : 'border-stroke-strong border-b-stroke-hover focus-visible:border-brand',
  );
}

export type FieldProps = FieldState & {
  label: ReactNode;
  required?: boolean | undefined;
  className?: string | undefined;
  children: ReactNode;
};

/** Label above the control, hint or error below it. */
export function Field({
  label,
  required,
  className,
  controlId,
  messageId,
  message,
  hasError,
  children,
}: FieldProps) {
  return (
    <div className={cx('flex min-w-0 flex-col gap-1', className)}>
      <label htmlFor={controlId} className="text-body font-semibold text-fg">
        {label}
        {required && (
          <span aria-hidden="true" className="ms-0.5 text-danger">
            *
          </span>
        )}
      </label>
      {children}
      {messageId && (
        <p
          id={messageId}
          className={cx('text-caption', hasError ? 'text-danger' : 'text-fg-subtle')}
        >
          {message}
        </p>
      )}
    </div>
  );
}
