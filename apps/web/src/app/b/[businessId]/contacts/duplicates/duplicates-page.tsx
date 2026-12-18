'use client';

import { hasPermission } from '@marketing-os/contracts';
import { useCallback, useEffect, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import type { DuplicateFlag } from '@/components/contacts/contact-model';
import { toDuplicateFlag } from '@/components/contacts/contacts-adapter';
import { DuplicateReview, type DuplicateReviewState } from '@/components/contacts/duplicate-review';
import { describeError } from '@/lib/api/errors';
import { newIdempotencyKey, useApi } from '@/lib/api/hooks';

/** Open duplicate flags, newest first: "Not a duplicate" dismisses one. Nothing is merged (D19). */
export function DuplicatesPage() {
  const { business } = useBusiness();
  const api = useApi();
  const base = `/b/${business.id}/contacts`;
  const [state, setState] = useState<DuplicateReviewState>({ status: 'loading' });
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const fetchPage = useCallback(
    async (cursor: string | undefined, signal?: AbortSignal) => {
      const page = await api.listDuplicates(business.id, { cursor, limit: 20 }, signal);
      return { flags: page.data.map(toDuplicateFlag), nextCursor: page.nextCursor };
    },
    [api, business.id],
  );

  const show = useCallback((flags: DuplicateFlag[], cursor: string | null) => {
    setState({ status: 'success', flags });
    setNextCursor(cursor);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchPage(undefined, controller.signal).then(
      (page) => {
        show(page.flags, page.nextCursor);
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({ status: 'error', message: describeError(error) });
      },
    );
    return () => {
      controller.abort();
    };
  }, [fetchPage, show]);

  const flags = state.status === 'success' ? state.flags : [];

  return (
    <DuplicateReview
      state={state}
      business={business}
      hrefFor={(id) => `${base}/${id}`}
      backHref={base}
      canDecide={hasPermission(business.role, 'drafts.write')}
      onNotDuplicate={async (flagId) => {
        await api.dismissDuplicate(business.id, flagId, newIdempotencyKey());
        show(
          flags.filter((flag) => flag.id !== flagId),
          nextCursor,
        );
      }}
      onRetry={() => {
        setState({ status: 'loading' });
        fetchPage(undefined).then(
          (page) => {
            show(page.flags, page.nextCursor);
          },
          (error: unknown) => {
            setState({ status: 'error', message: describeError(error) });
          },
        );
      }}
      hasMore={nextCursor !== null}
      loadingMore={loadingMore}
      onLoadMore={() => {
        if (nextCursor === null || loadingMore) return;
        setLoadingMore(true);
        fetchPage(nextCursor)
          .then((page) => {
            show([...flags, ...page.flags], page.nextCursor);
          })
          .catch((error: unknown) => {
            setState({ status: 'error', message: describeError(error) });
          })
          .finally(() => {
            setLoadingMore(false);
          });
      }}
    />
  );
}
