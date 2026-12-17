'use client';

import { useId, useState } from 'react';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorIcon, InboxIcon } from '@/components/ui/icons';
import { PageHeader } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { TextField } from '@/components/ui/text-field';
import { cx } from '@/lib/cx';
import { formatDate } from '@/lib/format';

/**
 * Display-only approval item for the Approvals Inbox. Not an API contract type: when Dev A's
 * approvals contract lands, an adapter maps the parsed API response into this shape.
 */
export type ApprovalItem = {
  id: string;
  title: string;
  summary: string;
  /** Whether the server considers this item pending a decision. */
  isPending: boolean;
  /** Server-derived or adapter-mapped status label. */
  statusLabel: string;
  statusTone?: BadgeTone | undefined;
  /** Optional expanded details. */
  details?: string | undefined;
  /** Structured key/value facts from the API (never stored action input). */
  metaLines?: readonly { label: string; value: string }[] | undefined;
  reason?: string | null | undefined;
  decisionNote?: string | null | undefined;
  requestedBy?: string | undefined;
  /** ISO 8601 timestamp. Formatted using `business` when provided. */
  createdAt?: string | undefined;
  /** Whether the current member may approve/reject (UI comfort only; API enforces). */
  canDecide?: boolean | undefined;
  /** Whether the current member may cancel (UI comfort only; API enforces). */
  canCancel?: boolean | undefined;
};

export type ApprovalsInboxState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'unavailable'; message?: string | undefined }
  | { status: 'success'; items: readonly ApprovalItem[] };

export type ApprovalsInboxProps = {
  state: ApprovalsInboxState;
  /** Business locale and timezone for timestamp formatting (CLAUDE.md rule 15). */
  business?: { locale: string; timezone: string } | null | undefined;
  /** ID of the approval currently awaiting a server decision. */
  submittingId?: string | null | undefined;
  /** Whether a rejection note is required before calling `onReject`. */
  requireRejectNote?: boolean | undefined;
  /** Inline error message keyed to an approval item (e.g. failed approve/reject). */
  itemError?: { id: string; message: string } | null | undefined;
  onApprove?: ((id: string) => void) | undefined;
  onReject?: ((id: string, note: string) => void) | undefined;
  onCancel?: ((id: string) => void) | undefined;
  statusFilter?: string | undefined;
  statusOptions?: readonly { value: string; label: string }[] | undefined;
  onStatusFilterChange?: ((value: string) => void) | undefined;
  onRetry?: (() => void) | undefined;
  hasMore?: boolean | undefined;
  loadingMore?: boolean | undefined;
  onLoadMore?: (() => void) | undefined;
  title?: string;
  className?: string | undefined;
};

/**
 * Approvals Inbox presentation layer (V1 plan 9.7).
 *
 * Pending items are always rendered before decided items. Decisions are never optimistically
 * applied: items stay in place until the parent updates `state` after server confirmation.
 */
export function ApprovalsInbox({
  state,
  business,
  submittingId = null,
  requireRejectNote = false,
  itemError = null,
  onApprove,
  onReject,
  onCancel,
  statusFilter = '',
  statusOptions,
  onStatusFilterChange,
  onRetry,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  title = 'Approvals',
  className,
}: ApprovalsInboxProps) {
  const headingId = useId();

  const items = state.status === 'success' ? state.items : [];
  const pendingCount = items.filter((item) => item.isPending).length;
  const ordered = [
    ...items.filter((item) => item.isPending),
    ...items.filter((item) => !item.isPending),
  ];

  const description =
    state.status === 'success'
      ? pendingCount > 0
        ? `${pendingCount} pending ${pendingCount === 1 ? 'approval' : 'approvals'} awaiting review.`
        : 'No pending approvals right now.'
      : 'Review and decide pending items for this business.';

  return (
    <section aria-labelledby={headingId} className={cx('flex min-w-0 flex-col gap-6', className)}>
      <PageHeader
        title={<span id={headingId}>{title}</span>}
        description={description}
        actions={
          statusOptions &&
          statusOptions.length > 0 &&
          onStatusFilterChange && (
            <div className="w-full sm:w-48">
              <Select
                label="Filter by status"
                value={statusFilter}
                onChange={(event) => {
                  onStatusFilterChange(event.target.value);
                }}
              >
                {statusOptions.map((option) => (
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
        <SkeletonGroup label="Loading approvals…">
          <div className="flex flex-col gap-3">
            {[0, 1, 2].map((key) => (
              <Card key={key}>
                <Skeleton className="h-4 w-48" />
                <Skeleton className="mt-2 h-3 w-full max-w-md" />
              </Card>
            ))}
          </div>
        </SkeletonGroup>
      )}

      {state.status === 'error' && (
        <Card>
          <EmptyState
            icon={<ErrorIcon />}
            title="Approvals could not be loaded"
            description={state.message}
            action={onRetry && <Button onClick={onRetry}>Try again</Button>}
          />
        </Card>
      )}

      {state.status === 'unavailable' && (
        <Card>
          <EmptyState
            icon={<InboxIcon />}
            title="Approvals are unavailable"
            description={
              state.message ?? 'Approvals cannot be loaded right now. Please try again later.'
            }
          />
        </Card>
      )}

      {state.status === 'success' && ordered.length === 0 && (
        <Card>
          <EmptyState
            icon={<InboxIcon />}
            title="No approvals yet"
            description="Items that require your approval will appear here."
          />
        </Card>
      )}

      {state.status === 'success' && ordered.length > 0 && (
        <ul className="flex flex-col gap-3">
          {ordered.map((item) => (
            <ApprovalRow
              key={item.id}
              item={item}
              business={business}
              isSubmitting={submittingId === item.id}
              requireRejectNote={requireRejectNote}
              errorMessage={itemError?.id === item.id ? itemError.message : undefined}
              onApprove={onApprove}
              onReject={onReject}
              onCancel={onCancel}
            />
          ))}
        </ul>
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

function ApprovalRow({
  item,
  business,
  isSubmitting,
  requireRejectNote,
  errorMessage,
  onApprove,
  onReject,
  onCancel,
}: {
  item: ApprovalItem;
  business?: { locale: string; timezone: string } | null | undefined;
  isSubmitting: boolean;
  requireRejectNote: boolean;
  errorMessage?: string | undefined;
  onApprove?: ((id: string) => void) | undefined;
  onReject?: ((id: string, note: string) => void) | undefined;
  onCancel?: ((id: string) => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | undefined>(undefined);

  const timestamp = item.createdAt && business ? formatDate(item.createdAt, business) : null;

  function handleConfirmReject() {
    if (isSubmitting || !onReject) return;
    const trimmed = note.trim();
    if (requireRejectNote && trimmed === '') {
      setNoteError('Please enter a reason for rejecting.');
      return;
    }
    setNoteError(undefined);
    onReject(item.id, trimmed);
  }

  return (
    <li className="min-w-0">
      <Card>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-title-3 text-fg">{item.title}</h2>
              <Badge tone={item.statusTone ?? (item.isPending ? 'warning' : 'neutral')}>
                {item.statusLabel}
              </Badge>
            </div>

            <p className="mt-1 text-body text-fg-muted">{item.summary}</p>
            {item.reason && (
              <p className="mt-1 text-caption text-fg-subtle">Reason: {item.reason}</p>
            )}
            {item.decisionNote && (
              <p className="mt-1 text-caption text-fg-muted">Decision note: {item.decisionNote}</p>
            )}

            {(item.requestedBy || timestamp) && (
              <p className="mt-1.5 text-caption text-fg-subtle">
                {item.requestedBy && <span>Requested by {item.requestedBy}</span>}
                {item.requestedBy && timestamp && <span> · </span>}
                {timestamp && <span>{timestamp}</span>}
              </p>
            )}

            {(item.details || (item.metaLines && item.metaLines.length > 0)) && (
              <div className="mt-2">
                <Button
                  size="sm"
                  variant="subtle"
                  aria-expanded={expanded}
                  onClick={() => {
                    setExpanded((open) => !open);
                  }}
                >
                  {expanded ? 'Hide details' : 'View details'}
                </Button>
                {expanded && (
                  <div className="mt-2 flex flex-col gap-1.5 rounded-md bg-surface-subtle p-3 text-body text-fg">
                    {item.details && <p className="whitespace-pre-wrap">{item.details}</p>}
                    {item.metaLines && item.metaLines.length > 0 && (
                      <dl className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                        {item.metaLines.map((line) => (
                          <div key={`${line.label}-${line.value}`} className="text-caption">
                            <dt className="inline font-semibold text-fg-muted">{line.label}: </dt>
                            <dd className="inline text-fg">{line.value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {item.isPending && (onApprove || onReject || onCancel) && (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {item.canDecide !== false && onApprove && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={isSubmitting}
                  aria-busy={isSubmitting ? true : undefined}
                  onClick={() => {
                    if (isSubmitting) return;
                    onApprove(item.id);
                  }}
                >
                  {isSubmitting ? 'Submitting…' : 'Approve'}
                </Button>
              )}
              {item.canDecide !== false && onReject && !rejecting && (
                <Button
                  size="sm"
                  variant="danger"
                  disabled={isSubmitting}
                  onClick={() => {
                    setRejecting(true);
                    setNoteError(undefined);
                  }}
                >
                  Reject
                </Button>
              )}
              {item.canCancel && onCancel && !rejecting && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isSubmitting}
                  onClick={() => {
                    if (isSubmitting) return;
                    onCancel(item.id);
                  }}
                >
                  Cancel request
                </Button>
              )}
            </div>
          )}
        </div>

        {item.isPending && rejecting && onReject && (
          <div className="mt-4 flex flex-col gap-3 border-t border-stroke pt-4">
            <TextField
              label={requireRejectNote ? 'Rejection note (required)' : 'Rejection note'}
              value={note}
              disabled={isSubmitting}
              required={requireRejectNote}
              error={noteError}
              placeholder="Explain what needs to change"
              onChange={(event) => {
                setNote(event.target.value);
                if (noteError) setNoteError(undefined);
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="danger"
                disabled={isSubmitting}
                aria-busy={isSubmitting ? true : undefined}
                onClick={handleConfirmReject}
              >
                {isSubmitting ? 'Submitting…' : 'Confirm reject'}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={isSubmitting}
                onClick={() => {
                  setRejecting(false);
                  setNoteError(undefined);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        {errorMessage && (
          <p role="alert" className="mt-3 text-caption text-danger-fg">
            {errorMessage}
          </p>
        )}
      </Card>
    </li>
  );
}
