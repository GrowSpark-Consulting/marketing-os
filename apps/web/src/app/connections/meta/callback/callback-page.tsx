'use client';

import { useAuth } from '@clerk/nextjs';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { META_CONNECT_BUSINESS_STORAGE_KEY } from '@/app/b/[businessId]/settings/connections/connections-page';
import { MetaCallback, readMetaCallback, type MetaCallbackParams } from '@/components/meta';
import { createConnectionsEndpoints } from '@/lib/api/endpoints-connections';
import { useReverifiedAction } from '@/lib/api/hooks';

export function MetaCallbackPage() {
  const router = useRouter();
  const { getToken } = useAuth();
  const api = useMemo(() => createConnectionsEndpoints(() => getToken()), [getToken]);

  const [params] = useState<MetaCallbackParams>(() => {
    if (typeof window === 'undefined') return { kind: 'invalid' };
    return readMetaCallback(window.location.search);
  });

  const [businessId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      return window.sessionStorage.getItem(META_CONNECT_BUSINESS_STORAGE_KEY);
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.search) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  const completeAction = useReverifiedAction(
    async ({ code, state }: { code: string; state: string }) => {
      if (!businessId) {
        throw new Error('Missing business context. Please start again from Connected accounts.');
      }
      await api.completeMetaConnection(businessId, { code, state });
      try {
        window.sessionStorage.removeItem(META_CONNECT_BUSINESS_STORAGE_KEY);
      } catch {
        // Ignore storage errors.
      }
    },
  );

  const handleComplete = useCallback(
    (code: string, state: string) => completeAction({ code, state }),
    [completeAction],
  );

  const targetPath = (
    businessId ? `/b/${encodeURIComponent(businessId)}/settings/connections` : '/'
  ) as Route;

  const handleBack = useCallback(() => {
    router.push(targetPath);
  }, [router, targetPath]);

  const effectiveParams: MetaCallbackParams =
    params.kind === 'complete' && !businessId ? { kind: 'missing_business' } : params;

  return (
    <main className="mx-auto flex min-h-[60vh] max-w-lg items-center px-4 py-12">
      <div className="w-full">
        <MetaCallback
          params={effectiveParams}
          onComplete={handleComplete}
          onBack={handleBack}
          onStartAgain={businessId ? handleBack : undefined}
        />
      </div>
    </main>
  );
}
