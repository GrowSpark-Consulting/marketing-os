import { type ReactNode } from 'react';
import { cx } from '@/lib/cx';

export type EmptyStateProps = {
  title: ReactNode;
  description?: ReactNode;
  /** Decorative icon, e.g. <InboxIcon />. */
  icon?: ReactNode;
  /** The next useful step, e.g. a "Clear filters" or "Create" button. */
  action?: ReactNode;
  className?: string | undefined;
};

/** What to show when a list or screen has nothing yet, and what the user can do about it. */
export function EmptyState({ title, description, icon, action, className }: EmptyStateProps) {
  return (
    <div className={cx('flex flex-col items-center px-4 py-10 text-center', className)}>
      {icon && (
        <div className="mb-3 grid size-12 place-items-center rounded-full bg-surface-subtle text-fg-subtle [&_svg]:size-6">
          {icon}
        </div>
      )}
      <p className="text-subtitle font-semibold text-fg">{title}</p>
      {description && <p className="mt-1 max-w-sm text-body text-fg-subtle">{description}</p>}
      {action && <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}
