'use client';

import { UserButton } from '@clerk/nextjs';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { LoadError } from '@/components/business/business-frame';
import { AppShell } from '@/components/shell/app-shell';
import { SkeletonGroup, SkeletonText } from '@/components/ui/skeleton';
import { useApi, useApiData } from '@/lib/api/hooks';

export function HomeRedirect() {
  const api = useApi();
  const router = useRouter();
  const { state, reload } = useApiData('me', (signal) => api.getMe(signal));

  useEffect(() => {
    if (state.status !== 'success') return;
    const first = state.data.businesses[0];
    router.replace(first ? `/b/${first.id}` : '/businesses/new');
  }, [state, router]);

  return (
    <AppShell topBarEnd={<UserButton />}>
      {state.status === 'error' ? (
        <LoadError error={state.error} onRetry={reload} />
      ) : (
        <SkeletonGroup label="Opening your business">
          <SkeletonText lines={2} />
        </SkeletonGroup>
      )}
    </AppShell>
  );
}
