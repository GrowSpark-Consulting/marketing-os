import { type ComponentPropsWithRef, type ReactNode } from 'react';
import { cx } from '@/lib/cx';

export type CardProps = ComponentPropsWithRef<'section'>;

/** White surface on the grey canvas: 1px color/border edge, radius 6, padding 16 (Figma plugin spec). */
export function Card({ className, ...props }: CardProps) {
  return (
    <section
      className={cx('rounded-lg border border-stroke-strong bg-surface p-4', className)}
      {...props}
    />
  );
}

export type CardHeaderProps = {
  title: ReactNode;
  description?: ReactNode;
  /** Buttons or links aligned to the end of the header. */
  actions?: ReactNode;
  className?: string;
};

export function CardHeader({ title, description, actions, className }: CardHeaderProps) {
  return (
    // On a phone the actions move under the title instead of pushing the card wider (Day 14).
    <header className={cx('mb-3 flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="min-w-0 flex-1 basis-48">
        <h2 className="text-subtitle font-semibold text-fg">{title}</h2>
        {description && <p className="mt-0.5 text-body text-fg-subtle">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
