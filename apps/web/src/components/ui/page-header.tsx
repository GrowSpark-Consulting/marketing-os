import { type ReactNode } from 'react';
import { cx } from '@/lib/cx';

export type PageHeaderProps = {
  title: ReactNode;
  description?: ReactNode;
  /** Primary page actions, aligned to the end on wide screens and wrapped below on narrow ones. */
  actions?: ReactNode;
  className?: string;
};

/** The one h1 of a page, with an optional description and actions. */
export function PageHeader({ title, description, actions, className }: PageHeaderProps) {
  return (
    <header
      className={cx(
        'mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between',
        className,
      )}
    >
      <div className="min-w-0">
        <h1 className="text-title-2 font-semibold text-fg">{title}</h1>
        {description && <p className="mt-1 max-w-prose text-body text-fg-subtle">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
