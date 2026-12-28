'use client';

import { useAuth, useReverification } from '@clerk/nextjs';
import { reauthRequiredDetailsSchema, type ApiList } from '@marketing-os/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GetToken } from './client';
import { createEndpoints, type Endpoints } from './endpoints';
import { ApiRequestError, forbiddenReason } from './errors';

export { isReverificationCancelled } from './errors';

/** The API endpoints, signed with the current Clerk session token. */
export function useApi(): Endpoints {
  const { getToken } = useAuth();
  return useMemo(() => createEndpoints(() => getToken()), [getToken]);
}

/** One module's endpoints, signed the same way. Pass the module's `create…Endpoints` function. */
export function useEndpoints<T>(create: (getToken: GetToken) => T): T {
  const { getToken } = useAuth();
  return useMemo(() => create(() => getToken()), [create, getToken]);
}

/** A new key for one create or send action; reuse it if the same action is retried. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

/**
 * Keys for a form that may be sent again after a failure: the same content keeps its key, so a
 * request whose answer was lost never creates a second record; changed content gets a new key.
 */
export function useContentKey(): (content: unknown) => string {
  const last = useRef<{ content: string; key: string } | null>(null);
  return useCallback((content: unknown) => {
    const text = JSON.stringify(content);
    if (last.current?.content !== text) {
      last.current = { content: text, key: newIdempotencyKey() };
    }
    return last.current.key;
  }, []);
}

// ---- Step-up re-login (D1, CLAUDE.md rule 12) ------------------------------------------------------

/**
 * The hint Clerk's useReverification looks for (`clerk_error.reason = "reverification-error"`).
 * Clerk exports a builder for it only from its server entry, so the documented shape is built here.
 */
type ReverificationHint = {
  clerk_error: {
    type: 'forbidden';
    reason: 'reverification-error';
    metadata: { reverification: { level: 'first_factor'; afterMinutes: number } };
  };
};

function reverificationHint(error: unknown): ReverificationHint {
  const details =
    error instanceof ApiRequestError ? reauthRequiredDetailsSchema.safeParse(error.details) : null;
  return {
    clerk_error: {
      type: 'forbidden',
      reason: 'reverification-error',
      metadata: {
        // The API's check (requireRecentLogin) uses the most recent factor, so the first factor is
        // enough; the window is the API's own maxAgeMinutes.
        reverification: {
          level: 'first_factor',
          afterMinutes: details?.success ? details.data.maxAgeMinutes : 10,
        },
      },
    },
  };
}

function isReverificationHint(value: unknown): value is ReverificationHint {
  return (
    typeof value === 'object' &&
    value !== null &&
    'clerk_error' in value &&
    typeof value.clerk_error === 'object' &&
    value.clerk_error !== null &&
    'reason' in value.clerk_error &&
    value.clerk_error.reason === 'reverification-error'
  );
}

/**
 * Wraps an API action so that a 403 with `details.reason = "reauth_required"` opens Clerk's
 * re-verification dialog and then retries the same call once (same arguments, so the same
 * Idempotency-Key). Other errors are thrown unchanged. Cancelling throws an error for which
 * isReverificationCancelled is true.
 */
export function useReverifiedAction<A extends unknown[], R>(
  action: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  const reverified = useReverification(async (...args: A): Promise<R | ReverificationHint> => {
    try {
      return await action(...args);
    } catch (error) {
      if (forbiddenReason(error) === 'reauth_required') return reverificationHint(error);
      throw error;
    }
  });

  return useCallback(
    async (...args: A) => {
      const result: unknown = await reverified(...args);
      // Still refused after re-verification (or the hint came back again): report it as the API did.
      if (isReverificationHint(result)) {
        throw new ApiRequestError({
          status: 403,
          code: 'FORBIDDEN',
          message: 'Please sign in again to continue.',
          details: { reason: 'reauth_required' },
          requestId: null,
        });
      }
      return result as R;
    },
    [reverified],
  );
}

// ---- Loading data -----------------------------------------------------------------------------------

export type DataState<T> =
  { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'success'; data: T };

/**
 * Loads data for `key` (for example a business ID); a null key loads nothing. `reload()` loads it
 * again, keeping the current data on screen until the new data arrives.
 *
 * Nothing loads until Clerk has an active session: right after a sign-in redirect the session can
 * become active a moment after Clerk loads, and a load started then would have no token. The load
 * starts by itself once the session is active.
 */
export function useApiData<T>(
  requestedKey: string | null,
  load: (signal: AbortSignal) => Promise<T>,
): { state: DataState<T>; reload: () => void } {
  const { isSignedIn } = useAuth();
  const key = isSignedIn === true ? requestedKey : null;
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ key: string; version: number; state: DataState<T> }>();

  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    loadRef.current(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) {
          setResult({ key, version, state: { status: 'success', data } });
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setResult({ key, version, state: { status: 'error', error } });
        }
      },
    );
    return () => {
      controller.abort();
    };
  }, [key, version]);

  const reload = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);

  // A result for another key is stale: show loading. Data for an older version of the same key
  // stays on screen while it reloads; an old error does not (so "Try again" shows progress).
  const current =
    result !== undefined &&
    result.key === key &&
    (result.state.status === 'success' || result.version === version);
  let state: DataState<T> = current ? result.state : { status: 'loading' };
  // Signed out (Clerk has loaded and there is no session): say so instead of loading forever.
  if (isSignedIn === false && requestedKey !== null) state = { status: 'error', error: SIGNED_OUT };
  return { state, reload };
}

const SIGNED_OUT = new ApiRequestError({
  status: 401,
  code: 'UNAUTHENTICATED',
  message: 'You are not signed in.',
  requestId: null,
});

export type PagedList<T, E = unknown> = {
  /** The first page as it came, with what else the list says; undefined until it is there. */
  first: (ApiList<T> & E) | undefined;
  state: DataState<T[]>;
  /** True when the API returned a nextCursor. */
  hasMore: boolean;
  loadingMore: boolean;
  /** Loads the next page; rejects (for a toast) if it fails. */
  loadMore: () => Promise<void>;
  reload: () => void;
};

/**
 * A cursor-paginated list ({ data, nextCursor }): the first page loads with the key, "Show more"
 * appends the next ones. A reload starts again from the first page.
 */
export function usePagedList<T, E = unknown>(
  key: string | null,
  loadPage: (cursor: string | undefined, signal?: AbortSignal) => Promise<ApiList<T> & E>,
): PagedList<T, E> {
  const first = useApiData(key, (signal) => loadPage(undefined, signal));
  const firstPage = first.state.status === 'success' ? first.state.data : undefined;
  // Pages loaded after `base`; ignored once the first page is loaded again.
  const [more, setMore] = useState<{ base: ApiList<T>; items: T[]; nextCursor: string | null }>();
  const [loadingMore, setLoadingMore] = useState(false);
  const extra = more !== undefined && more.base === firstPage ? more : undefined;
  const nextCursor = extra ? extra.nextCursor : (firstPage?.nextCursor ?? null);

  const loadMore = useCallback(async () => {
    if (firstPage === undefined || nextCursor === null) return;
    setLoadingMore(true);
    try {
      const page = await loadPage(nextCursor);
      setMore({
        base: firstPage,
        items: [...(extra?.items ?? []), ...page.data],
        nextCursor: page.nextCursor,
      });
    } finally {
      setLoadingMore(false);
    }
  }, [firstPage, nextCursor, extra, loadPage]);

  const state: DataState<T[]> =
    first.state.status === 'success'
      ? { status: 'success', data: [...first.state.data.data, ...(extra?.items ?? [])] }
      : first.state;

  return {
    first: firstPage,
    state,
    hasMore: nextCursor !== null,
    loadingMore,
    loadMore,
    reload: first.reload,
  };
}
