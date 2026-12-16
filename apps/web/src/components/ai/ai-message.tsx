import { type ReactNode } from 'react';
import { DismissIcon, ErrorIcon, InfoIcon, WarningIcon } from '@/components/ui/icons';
import { cx } from '@/lib/cx';

export type AiMessageTone = 'info' | 'warning' | 'danger';

const TONE: Record<AiMessageTone, { box: string; icon: string; Icon: typeof InfoIcon }> = {
  info: { box: 'bg-brand-tint', icon: 'text-brand', Icon: InfoIcon },
  warning: { box: 'bg-warning-tint', icon: 'text-warning', Icon: WarningIcon },
  danger: { box: 'bg-danger-tint', icon: 'text-danger', Icon: ErrorIcon },
};

export type AiMessageProps = {
  tone: AiMessageTone;
  title: string;
  children?: ReactNode;
  /**
   * `status` (polite) for banners that can sit on every page, `alert` for an error the user just
   * caused, none for static text inside a dialog.
   */
  role?: 'status' | 'alert' | undefined;
  /** Accessible name of the region (with role). */
  label?: string | undefined;
  /** Shows a close button with this accessible name. */
  dismissLabel?: string | undefined;
  onDismiss?: (() => void) | undefined;
  className?: string | undefined;
};

/**
 * A message bar for the AI components (Figma "MessageBar": tinted fill, icon, title, text). Text
 * stays in the text colour on the light tints; the icon is decorative and the title says the
 * message in words, so colour is never the only signal.
 */
export function AiMessage({
  tone,
  title,
  children,
  role,
  label,
  dismissLabel,
  onDismiss,
  className,
}: AiMessageProps) {
  const { box, icon, Icon } = TONE[tone];
  return (
    <div
      role={role}
      aria-label={role ? label : undefined}
      className={cx('flex min-w-0 items-start gap-3 rounded-md px-4 py-3', box, className)}
    >
      <Icon className={cx('mt-0.5', icon)} />
      <div className="min-w-0 flex-1 text-body text-fg">
        <p className="font-semibold">{title}</p>
        {children !== undefined && <div className="mt-0.5">{children}</div>}
      </div>
      {onDismiss && (
        <button
          type="button"
          aria-label={dismissLabel ?? 'Dismiss'}
          onClick={onDismiss}
          className="-me-2 -my-1 grid size-8 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-black/5 hover:text-fg active:bg-black/10"
        >
          <DismissIcon />
        </button>
      )}
    </div>
  );
}
