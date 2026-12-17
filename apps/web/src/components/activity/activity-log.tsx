'use client';

import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorIcon } from '@/components/ui/icons';
import { PageHeader } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { cx } from '@/lib/cx';
import { formatDate } from '@/lib/format';

/**
 * Display-only activity entry. Not an API contract type: an adapter maps Dev A's response once
 * the activity contract lands.
 */
export type ActivityItem = {
  id: string;
  action: string;
  actorLabel?: string | undefined;
  targetLabel?: string | undefined;
  detail?: string | undefined;
  reason?: string | null | undefined;
  metadataText?: string | undefined;
  requestId?: string | undefined;
  /** ISO 8601 timestamp from the server. */
  createdAt: string;
};

export type ActivityFilterOption = {
  value: string;
  label: string;
};

export type ActivityLogState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'unavailable'; message?: string | undefined }
  | { status: 'success'; items: readonly ActivityItem[] };

export type ActivityLogProps = {
  state: ActivityLogState;
  /** Business locale and timezone (CLAUDE.md rule 15). Never falls back to browser timezone. */
  business?: { locale: string; timezone: string } | null | undefined;
  /** Optional filter options supplied by the parent once contract filters are confirmed. */
  filters?: readonly ActivityFilterOption[] | undefined;
  selectedFilter?: string | undefined;
  onFilterChange?: ((value: string) => void) | undefined;
  onRetry?: (() => void) | undefined;
  hasMore?: boolean | undefined;
  loadingMore?: boolean | undefined;
  onLoadMore?: (() => void) | undefined;
  title?: string;
  className?: string | undefined;
};

/**
 * Activity Log presentation layer (CLAUDE.md rule 18).
 * Formats timestamps strictly in the parent-supplied business timezone.
 */
export function ActivityLog({
  state,
  business,
  filters,
  selectedFilter = '',
  onFilterChange,
  onRetry,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  title = 'Activity',
  className,
}: ActivityLogProps) {
  const headingId = useId();
  const hasFilters = Boolean(filters && filters.length > 0 && onFilterChange);

  return (
    <section aria-labelledby={headingId} className={cx('flex min-w-0 flex-col gap-6', className)}>
      <PageHeader
        title={<span id={headingId}>{title}</span>}
        description="Chronological record of user, AI, and system actions for this business."
        actions={
          hasFilters &&
          filters &&
          onFilterChange && (
            <div className="w-full sm:w-56">
              <Select
                label="Filter activity"
                value={selectedFilter}
                onChange={(event) => {
                  onFilterChange(event.target.value);
                }}
              >
                {filters.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </div>
          )
        }
      />

      {state.status === 'loading' && (
        <Card>
          <SkeletonGroup label="Loading activity…">
            <div className="flex flex-col gap-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          </SkeletonGroup>
        </Card>
      )}

      {state.status === 'error' && (
        <Card>
          <EmptyState
            icon={<ErrorIcon />}
            title="Activity log could not be loaded"
            description={state.message}
            action={onRetry && <Button onClick={onRetry}>Try again</Button>}
          />
        </Card>
      )}

      {state.status === 'unavailable' && (
        <Card>
          <EmptyState
            title="Activity log is unavailable"
            description={
              state.message ??
              'Activity history cannot be loaded right now. Please try again later.'
            }
          />
        </Card>
      )}

      {state.status === 'success' && state.items.length === 0 && (
        <Card>
          <EmptyState
            title="No activity yet"
            description="Actions taken in this business will appear here."
          />
        </Card>
      )}

      {state.status === 'success' && state.items.length > 0 && (
        <Card className="p-0">
          <ul className="divide-y divide-stroke">
            {state.items.map((item) => {
              const timestamp = business
                ? formatDate(item.createdAt, business)
                : 'Timezone unavailable';
              return (
                <li
                  key={item.id}
                  className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-body text-fg">
                      {item.actorLabel && <span className="font-semibold">{item.actorLabel} </span>}
                      <span>{item.action}</span>
                      {item.targetLabel && (
                        <span className="font-medium text-fg"> — {item.targetLabel}</span>
                      )}
                    </p>
                    {item.reason && (
                      <p className="mt-0.5 text-caption text-fg-muted">Reason: {item.reason}</p>
                    )}
                    {item.detail && (
                      <p className="mt-0.5 text-caption text-fg-muted">{item.detail}</p>
                    )}
                    {item.metadataText && (
                      <p className="mt-0.5 font-mono text-caption text-fg-subtle">
                        {item.metadataText}
                      </p>
                    )}
                    {item.requestId && (
                      <p className="mt-0.5 font-mono text-caption text-fg-subtle">
                        Request ID: {item.requestId}
                      </p>
                    )}
                  </div>
                  <time
                    dateTime={item.createdAt}
                    className="shrink-0 text-caption text-fg-subtle tabular-nums"
                  >
                    {timestamp}
                  </time>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {state.status === 'success' && onLoadMore && hasMore && (
        <div className="flex justify-center">
          <Button variant="secondary" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? 'Loading more…' : 'Load more'}
          </Button>
        </div>
      )}
    </section>
  );
}
