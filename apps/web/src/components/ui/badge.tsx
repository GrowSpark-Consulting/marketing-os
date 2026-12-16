import { type ComponentPropsWithRef } from 'react';
import { cx } from '@/lib/cx';

export type BadgeTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

export type BadgeProps = ComponentPropsWithRef<'span'> & {
  tone?: BadgeTone;
};

// Figma "Badge" set: Tone = success, warning, error, info, neutral ("brand" here is "info").
// Fills and text from the screen-builder plugin; info and error text are darker than the plugin's
// for 4.5:1 contrast (design-system.md, "Accessibility deviations").
const tones: Record<BadgeTone, string> = {
  neutral: 'bg-canvas text-fg-muted',
  brand: 'bg-brand-tint text-brand-fg',
  success: 'bg-success-tint text-success',
  warning: 'bg-warning-tint text-warning-fg',
  danger: 'bg-danger-tint text-danger-fg',
};

/** Small status label. Colour is never the only signal: the text says the status too. */
export function Badge({ tone = 'neutral', className, ...props }: BadgeProps) {
  return (
    <span
      className={cx(
        // Padding 2×8, pill (radius 10 on a 20px badge), 12px semibold.
        'inline-flex h-5 items-center rounded-full px-2 text-caption font-semibold whitespace-nowrap',
        tones[tone],
        className,
      )}
      {...props}
    />
  );
}
