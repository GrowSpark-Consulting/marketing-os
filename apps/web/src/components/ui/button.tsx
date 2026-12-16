import { type ComponentPropsWithRef } from 'react';
import { cx } from '@/lib/cx';

export type ButtonVariant = 'primary' | 'secondary' | 'subtle' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export type ButtonProps = ComponentPropsWithRef<'button'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
};

// Figma "Button" set (Primary, Secondary, Subtle, Danger × Rest, Hover, Pressed, Disabled), 32px
// high. Rest styles from the screen-builder plugin: padding 6×16, radius 4, gap 6, 14px semibold.
// Hover, pressed and disabled fills are not readable yet (design-system.md, "Unverified").
const base =
  'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border font-semibold whitespace-nowrap ' +
  'transition-colors duration-100 select-none disabled:cursor-not-allowed';

const variants: Record<ButtonVariant, string> = {
  primary:
    'border-transparent bg-brand text-white hover:bg-brand-hover active:bg-brand-pressed ' +
    'disabled:bg-surface-pressed disabled:text-fg-disabled',
  secondary:
    'border-stroke-strong bg-surface text-fg hover:border-stroke-hover hover:bg-surface-hover ' +
    'active:bg-surface-pressed disabled:border-stroke disabled:bg-surface disabled:text-fg-disabled',
  // Subtle uses primary text. On the grey hover fill primary is 4.2:1, so hover darkens it.
  subtle:
    'border-transparent bg-transparent text-brand hover:bg-surface-hover hover:text-brand-hover ' +
    'active:bg-surface-pressed disabled:bg-transparent disabled:text-fg-disabled',
  danger:
    'border-transparent bg-danger text-white hover:bg-danger-hover ' +
    'disabled:bg-surface-pressed disabled:text-fg-disabled',
};

// md is the Figma size. sm and lg are not in the Figma set (kept for dense tables and forms).
const sizes: Record<ButtonSize, string> = {
  sm: 'h-7 px-3 text-caption',
  md: 'h-8 px-4 text-body',
  lg: 'h-10 px-5 text-body',
};

/** Button with Fluent-style variants. Defaults to type="button" so it never submits a form by accident. */
export function Button({
  variant = 'secondary',
  size = 'md',
  type = 'button',
  className,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(base, variants[variant], sizes[size], className)}
      {...props}
    />
  );
}
