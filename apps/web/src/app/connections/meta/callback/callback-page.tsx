'use client';

import { useAuth } from '@clerk/nextjs';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { META_CONNECT_BUSINESS_STORAGE_KEY } from '@/app/b/[businessId]/settings/connections/connections-page';
import {
  MetaCallback,
  readMetaCallback,
  toMetaConnectionView,
  type MetaCallbackParams,
} from '@/components/meta';
import { createConnectionsEndpoints } from '@/lib/api/endpoints-connections';
import { useReverifiedAction } from '@/lib/api/hooks';

type Landing = { params: MetaCallbackParams; businessId: string | null };

function readLanding(): Landing {
  let businessId: string | null = null;
  try {
    businessId = window.sessionStorage.getItem(META_CONNECT_BUSINESS_STORAGE_KEY);
  } catch {
    // Storage is blocked: the page asks to start again.
  }
  const params = readMetaCallback(window.location.search);
  // Never guess the business: without it, the code is not sent anywhere.
  return {
    params:
      params.kind === 'complete' && businessId === null ? { kind: 'missing_business' } : params,
    businessId,
  };
}

const neverChanges = () => () => undefined;
const notOnServer = () => null;

/**
 * What Facebook sent back, read once in the browser (the address is cleaned right after). Null
 * while the server renders and React hydrates, so both render the same page.
 */
function useLanding(): Landing | null {
  const [readOnce] = useState(() => {
    let landing: Landing | undefined;
    return () => (landing ??= readLanding());
  });
  return useSyncExternalStore(neverChanges, readOnce, notOnServer);
}

export function MetaCallbackPage() {
  const router = useRouter();
  const { getToken } = useAuth();
  const api = useMemo(() => createConnectionsEndpoints(() => getToken()), [getToken]);
  const landing = useLanding();
  const businessId = landing?.businessId ?? null;

  useEffect(() => {
    // The code and state leave the address bar and the history as soon as they are read.
    if (landing !== null && window.location.search) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [landing]);

  const completeAction = useReverifiedAction(
    async (business: string, body: { code: string; state: string }) => {
      const connection = await api.completeMetaConnection(business, body);
      try {
        window.sessionStorage.removeItem(META_CONNECT_BUSINESS_STORAGE_KEY);
      } catch {
        // Nothing to clean when storage is blocked.
      }
      return toMetaConnectionView(connection);
    },
  );

  const handleComplete = useCallback(
    (code: string, state: string) => {
      if (businessId === null) return Promise.reject(new Error('Missing business.'));
      return completeAction(businessId, { code, state });
    },
    [businessId, completeAction],
  );

  const handleBack = useCallback(() => {
    router.push(
      (businessId === null
        ? '/'
        : `/b/${encodeURIComponent(businessId)}/settings/connections`) as Route,
    );
  }, [router, businessId]);

  return (
    <main className="mx-auto flex min-h-[60vh] max-w-lg items-center px-4 py-12">
      <div className="w-full">
        {landing === null ? (
          <p role="status" className="text-body text-fg-muted">
            Finishing the connection… Keep this page open.
          </p>
        ) : (
          <MetaCallback
            params={landing.params}
            onComplete={handleComplete}
            onBack={handleBack}
            onStartAgain={businessId === null ? undefined : handleBack}
          />
        )}
      </div>
    </main>
  );
}
