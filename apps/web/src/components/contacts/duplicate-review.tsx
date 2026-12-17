'use client';

import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorIcon, SuccessIcon } from '@/components/ui/icons';
import { PageHeader } from '@/components/ui/page-header';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { describeError } from '@/lib/api/errors';
import { cx } from '@/lib/cx';
import { formatDate } from '@/lib/format';
import {
  CONTACT_SOURCE_LABELS,
  contactDisplayName,
  type ContactSummary,
  type DuplicateFlag,
  type DuplicateMatch,
} from './contact-model';
import { LeadStatusBadge } from './lead-status-badge';

export type DuplicateReviewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'success'; flags: readonly DuplicateFlag[] };

export type DuplicateReviewProps = {
  state: DuplicateReviewState;
  business: { locale: string; timezone: string };
  hrefFor: (contactId: string) => string;
  backHref: string;
  /** drafts.write (Owner, Admin, Editor). Viewers see the list only. */
  canDecide: boolean;
  /** Closes the flag; the parent removes it from `state` once the server confirms. */
  onNotDuplicate: (flagId: string) => void | Promise<void>;
  onRetry?: (() => void) | undefined;
  hasMore?: boolean | undefined;
  loadingMore?: boolean | undefined;
  onLoadMore?: (() => void) | undefined;
  className?: string | undefined;
};

const MATCH_LABELS: Record<DuplicateMatch, string> = { phone: 'phone number', email: 'email' };

function matchText(matchedOn: readonly DuplicateMatch[]): string {
  const parts = matchedOn.map((match) => MATCH_LABELS[match]);
  return `Same ${parts.join(' and ')}`;
}

/**
 * Duplicate review (Week 2 Backend Plan day 11): contacts that share a normalised phone or email,
 * side by side, with "Not a duplicate". Merging is not built yet and nothing is merged
 * automatically, so this screen only clears flags; to keep both, nothing else is needed.
 */
export function DuplicateReview({
  state,
  business,
  hrefFor,
  backHref,
  canDecide,
  onNotDuplicate,
  onRetry,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  className,
}: DuplicateReviewProps) {
  const headingId = useId();
  // One decision at a time across the list. The ref refuses a second call even before React
  // re-renders the disabled buttons, so double clicks are safe.
  const inFlight = useRef(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);

  async function decide(flagId: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPendingId(flagId);
    setError(null);
    try {
      await onNotDuplicate(flagId);
    } catch (caught) {
      setError({ id: flagId, message: describeError(caught) });
    } finally {
      inFlight.current = false;
      setPendingId(null);
    }
  }

  const flags = state.status === 'success' ? state.flags : [];

  return (
    <section aria-labelledby={headingId} className={cx('flex min-w-0 flex-col gap-4', className)}>
      <a href={backHref} className="text-body font-semibold text-brand hover:underline">
        ← All contacts
      </a>
      <PageHeader
        className="mb-0"
        title={<span id={headingId}>Possible duplicates</span>}
        description="Contacts with the same phone number or email. Merging comes later; for now, mark pairs that are different people."
      />

      {state.status === 'loading' && (
        <SkeletonGroup label="Loading possible duplicates…">
          <div className="flex flex-col gap-3">
            {[0, 1].map((key) => (
              <Skeleton key={key} className="h-32 w-full" />
            ))}
          </div>
        </SkeletonGroup>
      )}

      {state.status === 'error' && (
        <Card>
          <EmptyState
            icon={<ErrorIcon />}
            title="Possible duplicates could not be loaded"
            description={state.message}
            action={onRetry && <Button onClick={onRetry}>Try again</Button>}
          />
        </Card>
      )}

      {state.status === 'success' && flags.length === 0 && (
        <Card>
          <EmptyState
            icon={<SuccessIcon />}
            title="No possible duplicates"
            description="When two contacts share a phone number or email, they appear here for review."
          />
        </Card>
      )}

      {flags.length > 0 && (
        <ul className="flex flex-col gap-3">
          {flags.map((flag) => {
            const [first, second] = flag.contacts;
            const label = `${contactDisplayName(first)} and ${contactDisplayName(second)}`;
            return (
              <li key={flag.id} aria-label={label}>
                <Card>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-body font-semibold text-fg">
                      {matchText(flag.matchedOn)}
                      <span className="ms-2 text-caption font-normal text-fg-subtle">
                        Flagged {formatDate(flag.flaggedAt, business)}
                      </span>
                    </p>
                    {canDecide && (
                      <Button
                        disabled={pendingId !== null}
                        onClick={() => {
                          void decide(flag.id);
                        }}
                      >
                        {pendingId === flag.id ? 'Saving…' : 'Not a duplicate'}
                      </Button>
                    )}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <ContactCard
                      contact={first}
                      business={business}
                      href={hrefFor(first.id)}
                      matched={flag.matchedOn}
                    />
                    <ContactCard
                      contact={second}
                      business={business}
                      href={hrefFor(second.id)}
                      matched={flag.matchedOn}
                    />
                  </div>
                  {error?.id === flag.id && (
                    <p role="alert" className="mt-2 text-caption text-danger">
                      {error.message}
                    </p>
                  )}
                </Card>
              </li>
            );
          })}
        </ul>
      )}

      {state.status === 'success' && hasMore && onLoadMore && (
        <div className="flex justify-center">
          <Button disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? 'Loading more…' : 'Load more'}
          </Button>
        </div>
      )}
    </section>
  );
}

function ContactCard({
  contact,
  business,
  href,
  matched,
}: {
  contact: ContactSummary;
  business: { locale: string; timezone: string };
  href: string;
  matched: readonly DuplicateMatch[];
}) {
  return (
    <div className="min-w-0 rounded-md border border-stroke p-3">
      <a href={href} className="text-body font-semibold text-brand hover:underline">
        {contactDisplayName(contact)}
      </a>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-small">
        <dt className="text-fg-muted">Phone</dt>
        <dd className={cx('text-fg tabular-nums', matched.includes('phone') && 'font-semibold')}>
          {contact.phone ?? '—'}
        </dd>
        <dt className="text-fg-muted">Email</dt>
        <dd className={cx('break-all text-fg', matched.includes('email') && 'font-semibold')}>
          {contact.email ?? '—'}
        </dd>
        <dt className="text-fg-muted">Status</dt>
        <dd>
          <LeadStatusBadge status={contact.leadStatus} />
        </dd>
        <dt className="text-fg-muted">Source</dt>
        <dd className="text-fg">{CONTACT_SOURCE_LABELS[contact.source]}</dd>
        <dt className="text-fg-muted">Added</dt>
        <dd className="text-fg">{formatDate(contact.createdAt, business)}</dd>
      </dl>
    </div>
  );
}
