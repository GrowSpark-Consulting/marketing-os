'use client';

import { UserButton } from '@clerk/nextjs';
import { AppShell } from '@/components/shell/app-shell';
import { BusinessLocked } from './business-locked';

/** Not under /b/{businessId}: everything there is locked while a deletion is scheduled. */
export function BusinessDeletionPage({ businessId }: { businessId: string }) {
  return (
    <AppShell topBarEnd={<UserButton />}>
      <BusinessLocked businessId={businessId} />
    </AppShell>
  );
}
