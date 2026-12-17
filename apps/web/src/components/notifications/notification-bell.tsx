'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorIcon } from '@/components/ui/icons';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { cx } from '@/lib/cx';
import { formatDate } from '@/lib/format';

/**
 * Display-only notification item. Not an API contract type: an adapter maps Dev A's response
 * once the notifications contract lands.
 */
export type NotificationItem = {
  id: string;
  title: string;
  body?: string | undefined;
  read: boolean;
  /** ISO 8601 timestamp formatted in `business` timezone when provided. */
  createdAt?: string | undefined;
};

export type NotificationBellState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'unavailable'; message?: string | undefined }
  | { status: 'success'; items: readonly NotificationItem[] };

export type NotificationBellProps = {
  state: NotificationBellState;
  unreadCount: number;
  business?: { locale: string; timezone: string } | null | undefined;
  /** IDs currently being marked as read by the parent (prevents duplicate callbacks). */
  markingIds?: readonly string[] | undefined;
  onOpenNotification?: ((item: NotificationItem) => void) | undefined;
  onMarkAsRead?: ((id: string) => void) | undefined;
  onMarkAllRead?: (() => void) | undefined;
  markingAll?: boolean | undefined;
  onRetry?: (() => void) | undefined;
  className?: string | undefined;
};

/**
 * Notification bell and dropdown panel for the application shell.
 * Driven purely by props and callbacks; never initiates polling, WebSockets, or approval actions.
 */
export function NotificationBell({
  state,
  unreadCount,
  business,
  markingIds = [],
  onOpenNotification,
  onMarkAsRead,
  onMarkAllRead,
  markingAll = false,
  onRetry,
  className,
}: NotificationBellProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }

    function handlePointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [open]);

  const badgeText = unreadCount > 99 ? '99+' : String(Math.max(0, unreadCount));
  const buttonLabel = unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications';

  return (
    <div ref={containerRef} className={cx('relative inline-flex', className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={buttonLabel}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen((current) => !current);
        }}
        className="relative inline-flex size-8 items-center justify-center rounded-md border border-transparent text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-brand"
      >
        <BellIcon />
        {unreadCount > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[11px] leading-4 font-semibold text-white tabular-nums"
          >
            {badgeText}
          </span>
        )}
      </button>

      {open && (
        <div
          id={panelId}
          role="region"
          aria-label="Notifications"
          className="absolute top-full right-0 z-50 mt-2 w-[min(22rem,calc(100vw-2rem))] rounded-lg border border-stroke bg-surface p-3 shadow-flyout"
        >
          <div className="mb-2 flex items-center justify-between gap-2 border-b border-stroke pb-2">
            <h2 className="text-body font-semibold text-fg">Notifications</h2>
            <div className="flex items-center gap-2">
              {unreadCount > 0 && (
                <span className="text-caption font-semibold text-brand-fg tabular-nums">
                  {unreadCount} unread
                </span>
              )}
              {unreadCount > 0 && onMarkAllRead && (
                <Button
                  size="sm"
                  variant="subtle"
                  disabled={markingAll}
                  onClick={() => {
                    if (markingAll) return;
                    onMarkAllRead();
                  }}
                >
                  {markingAll ? 'Saving…' : 'Mark all read'}
                </Button>
              )}
            </div>
          </div>

          {state.status === 'loading' && (
            <SkeletonGroup label="Loading notifications…">
              <div className="flex flex-col gap-2 py-1">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            </SkeletonGroup>
          )}

          {state.status === 'error' && (
            <EmptyState
              className="py-4"
              icon={<ErrorIcon />}
              title="Could not load notifications"
              description={state.message}
              action={
                onRetry && (
                  <Button size="sm" onClick={onRetry}>
                    Try again
                  </Button>
                )
              }
            />
          )}

          {state.status === 'unavailable' && (
            <EmptyState
              className="py-4"
              title="Notifications unavailable"
              description={
                state.message ?? 'Notifications cannot be loaded right now. Try again later.'
              }
            />
          )}

          {state.status === 'success' && state.items.length === 0 && (
            <EmptyState
              className="py-4"
              title="No notifications"
              description="You are all caught up."
            />
          )}

          {state.status === 'success' && state.items.length > 0 && (
            <ul className="flex max-h-80 flex-col gap-1.5 overflow-y-auto">
              {state.items.map((item) => {
                const isMarking = markingIds.includes(item.id);
                const time =
                  item.createdAt && business ? formatDate(item.createdAt, business) : null;
                return (
                  <li
                    key={item.id}
                    className={cx(
                      'rounded-md border p-2.5 text-body',
                      item.read
                        ? 'border-stroke bg-surface text-fg-muted'
                        : 'border-brand/30 bg-brand-tint/50 text-fg',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {!item.read && (
                            <span className="text-caption font-semibold text-brand-fg">Unread</span>
                          )}
                          {onOpenNotification ? (
                            <button
                              type="button"
                              onClick={() => {
                                onOpenNotification(item);
                              }}
                              className="text-left font-semibold text-fg hover:underline focus-visible:outline-2 focus-visible:outline-brand"
                            >
                              {item.title}
                            </button>
                          ) : (
                            <p className="font-semibold text-fg">{item.title}</p>
                          )}
                        </div>
                        {item.body && (
                          <p className="mt-0.5 text-caption text-fg-muted">{item.body}</p>
                        )}
                        {time && <p className="mt-1 text-caption text-fg-subtle">{time}</p>}
                      </div>

                      {!item.read && onMarkAsRead && (
                        <Button
                          size="sm"
                          variant="subtle"
                          disabled={isMarking}
                          onClick={() => {
                            if (isMarking || item.read) return;
                            onMarkAsRead(item.id);
                          }}
                        >
                          {isMarking ? 'Saving…' : 'Mark read'}
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function BellIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="size-4 shrink-0"
    >
      <path d="M4 6.5a4 4 0 018 0c0 2.5 1 3.75 1.5 4.25H2.5C3 10.25 4 9 4 6.5z" />
      <path d="M6.5 12.25a1.5 1.5 0 003 0" />
    </svg>
  );
}
