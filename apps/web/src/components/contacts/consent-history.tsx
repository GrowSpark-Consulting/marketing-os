'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { describeError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/format';
import {
  CONSENT_CHANNEL_LABELS,
  CONSENT_SOURCE_LABELS,
  type ConsentRecord,
} from './contact-model';

/** One record in a contact's consent history, oldest last (the server's order). */
export type ConsentHistoryEntry = ConsentRecord & {
  id: string;
  /** Who recorded it: a team member's name, "AI", "System" or "A team member". */
  recordedByLabel: string;
};

export type ConsentHistoryPage = {
  entries: ConsentHistoryEntry[];
  nextCursor: string | null;
};

export type ConsentHistoryProps = {
  business: { locale: string; timezone: string };
  /** Loads one page (`cursor` null for the first). */
  onLoad: (cursor: string | null) => Promise<ConsentHistoryPage>;
  /**
   * Change this after a new record is saved: an open history reloads its first page, a closed one
   * stays closed.
   */
  reloadKey?: number | undefined;
};

type HistoryState =
  | { status: 'closed' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; entries: ConsentHistoryEntry[]; nextCursor: string | null };

/**
 * Every consent record for a contact (D19, `GET …/consents`): each grant and withdrawal on each
 * channel, with how, when, the wording shown and who recorded it. The panel above it shows only the
 * latest per channel; this answers "when did they agree, and what did they see?" for an audit.
 * Hidden until asked for, so opening a contact makes no extra request.
 */
export function ConsentHistory({ business, onLoad, reloadKey = 0 }: ConsentHistoryProps) {
  const [state, setState] = useState<HistoryState>({ status: 'closed' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  // Answers that arrive after a newer request started are ignored.
  const requestRef = useRef(0);
  const openRef = useRef(false);

  const loadFirst = useCallback(() => {
    const request = ++requestRef.current;
    setState({ status: 'loading' });
    setMoreError(null);
    onLoad(null).then(
      (page) => {
        if (request !== requestRef.current) return;
        setState({ status: 'ready', entries: page.entries, nextCursor: page.nextCursor });
      },
      (error: unknown) => {
        if (request !== requestRef.current) return;
        setState({ status: 'error', message: describeError(error) });
      },
    );
  }, [onLoad]);

  useEffect(() => {
    if (openRef.current) loadFirst();
    // Only a new reloadKey reloads; loadFirst changing alone must not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey]);

  if (state.status === 'closed') {
    return (
      <div>
        <Button
          variant="subtle"
          size="sm"
          onClick={() => {
            openRef.current = true;
            loadFirst();
          }}
        >
          Show consent history
        </Button>
      </div>
    );
  }

  const hide = (
    <Button
      variant="subtle"
      size="sm"
      onClick={() => {
        openRef.current = false;
        requestRef.current += 1;
        setState({ status: 'closed' });
      }}
    >
      Hide consent history
    </Button>
  );

  return (
    <section aria-label="Consent history" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-body font-semibold text-fg">Consent history</h3>
        {hide}
      </div>

      {state.status === 'loading' && (
        <p role="status" className="text-small text-fg-muted">
          Loading consent history…
        </p>
      )}

      {state.status === 'error' && (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="text-small text-danger">Could not load the consent history. {state.message}</p>
          <Button size="sm" onClick={loadFirst}>
            Try again
          </Button>
        </div>
      )}

      {state.status === 'ready' && state.entries.length === 0 && (
        <p className="text-small text-fg-subtle">No consent has been recorded for this contact.</p>
      )}

      {state.status === 'ready' && state.entries.length > 0 && (
        <ol className="flex flex-col gap-2">
          {state.entries.map((entry) => (
            <li key={entry.id} className="rounded-md border border-stroke p-3 text-small">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-fg">
                  {CONSENT_CHANNEL_LABELS[entry.channel]}
                </span>
                {entry.status === 'granted' ? (
                  <Badge tone="success">Given</Badge>
                ) : (
                  <Badge tone="danger">Withdrawn</Badge>
                )}
                <span className="text-fg-muted">
                  {formatDateTime(entry.recordedAt, business)}
                </span>
              </div>
              <p className="mt-1 text-fg-muted">
                {CONSENT_SOURCE_LABELS[entry.source]} · {entry.recordedByLabel}
              </p>
              {entry.wording && <p className="mt-1 text-fg">“{entry.wording}”</p>}
              {entry.ipAddress && (
                <p className="mt-1 text-fg-subtle tabular-nums">IP address {entry.ipAddress}</p>
              )}
            </li>
          ))}
        </ol>
      )}

      {state.status === 'ready' && state.nextCursor !== null && (
        <div className="flex flex-col items-start gap-2">
          {moreError && (
            <p role="alert" className="text-small text-danger">
              Could not load more. {moreError}
            </p>
          )}
          <Button
            size="sm"
            disabled={loadingMore}
            onClick={() => {
              if (state.nextCursor === null || loadingMore) return;
              const request = requestRef.current;
              setLoadingMore(true);
              setMoreError(null);
              onLoad(state.nextCursor)
                .then((page) => {
                  if (request !== requestRef.current) return;
                  setState((current) =>
                    current.status === 'ready'
                      ? {
                          status: 'ready',
                          entries: [...current.entries, ...page.entries],
                          nextCursor: page.nextCursor,
                        }
                      : current,
                  );
                })
                .catch((error: unknown) => {
                  if (request === requestRef.current) setMoreError(describeError(error));
                })
                .finally(() => {
                  setLoadingMore(false);
                });
            }}
          >
            {loadingMore ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </section>
  );
}
