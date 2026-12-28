'use client';

import { UserButton } from '@clerk/nextjs';
import type { MeResponse } from '@marketing-os/contracts';
import Link from 'next/link';
import { useMemo, type ReactNode } from 'react';
import { AiUsageProvider } from '@/components/ai/ai-usage-context';
import { ShellNotifications } from '@/components/notifications/shell-notifications';
import { AppShell } from '@/components/shell/app-shell';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorIcon, InboxIcon } from '@/components/ui/icons';
import { SkeletonGroup, SkeletonText } from '@/components/ui/skeleton';
import { useApi, useApiData } from '@/lib/api/hooks';
import { ApiRequestError, describeError, isNotFound } from '@/lib/api/errors';
import { BusinessProvider } from './business-context';
import { BusinessNav } from './business-nav';
import { BusinessSwitcher } from './business-switcher';

function TopBar({
  me,
  currentId,
  business,
}: {
  me: MeResponse | undefined;
  currentId?: string;
  business?: { locale: string; timezone: string } | undefined;
}) {
  return (
    <>
      {me && <BusinessSwitcher businesses={me.businesses} currentId={currentId} />}
      {currentId && <ShellNotifications businessId={currentId} business={business} />}
      <UserButton />
    </>
  );
}

/** "No access" (Frontend Plan, section 2): the same page whether the business exists or not. */
export function NoAccess({ me }: { me: MeResponse | undefined }) {
  return (
    <AppShell topBarEnd={<TopBar me={me} />}>
      <EmptyState
        icon={<InboxIcon />}
        titleAs="h1"
        title="You do not have access to this business"
        description="The link may be wrong, or you are no longer a member. Choose one of your businesses or create a new one."
        action={
          me && me.businesses.length > 0 ? (
            <BusinessSwitcher businesses={me.businesses} />
          ) : (
            <Link
              href="/businesses/new"
              className="inline-flex h-8 items-center rounded-md bg-brand px-4 font-semibold text-white hover:bg-brand-hover"
            >
              Create a business
            </Link>
          )
        }
      />
    </AppShell>
  );
}

export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <EmptyState
      icon={<ErrorIcon />}
      titleAs="h1"
      title="This page could not be loaded"
      description={describeError(error)}
      action={<Button onClick={onRetry}>Try again</Button>}
    />
  );
}

/** A VALIDATION_ERROR on the business ID (not a UUID) means the same as NOT_FOUND to the user. */
function isNoAccess(error: unknown): boolean {
  return (
    isNotFound(error) || (error instanceof ApiRequestError && error.code === 'VALIDATION_ERROR')
  );
}

/**
 * Everything under /b/{businessId}/…: loads /me and the business, then renders the shell with the
 * business navigation and switcher. The business ID comes only from the URL.
 */
export function BusinessFrame({
  businessId,
  children,
}: {
  businessId: string;
  children: ReactNode;
}) {
  const api = useApi();
  const me = useApiData('me', (signal) => api.getMe(signal));
  const business = useApiData(businessId, (signal) => api.getBusiness(businessId, signal));
  const meData = me.state.status === 'success' ? me.state.data : undefined;

  const reloadMe = me.reload;
  const reloadBusiness = business.reload;
  const value = useMemo(
    () =>
      business.state.status === 'success' && meData
        ? {
            business: business.state.data,
            me: meData,
            reload: () => {
              reloadMe();
              reloadBusiness();
            },
          }
        : null,
    [business.state, meData, reloadMe, reloadBusiness],
  );

  if (business.state.status === 'error' && isNoAccess(business.state.error)) {
    return <NoAccess me={meData} />;
  }

  const nav = <BusinessNav businessId={businessId} />;
  const topBar = (
    <TopBar
      me={meData}
      currentId={businessId}
      business={
        business.state.status === 'success'
          ? { locale: business.state.data.locale, timezone: business.state.data.timezone }
          : undefined
      }
    />
  );

  if (business.state.status === 'error' || me.state.status === 'error') {
    const error =
      business.state.status === 'error'
        ? business.state.error
        : me.state.status === 'error'
          ? me.state.error
          : undefined;
    return (
      <AppShell nav={nav} topBarEnd={topBar}>
        <LoadError
          error={error}
          onRetry={() => {
            reloadMe();
            reloadBusiness();
          }}
        />
      </AppShell>
    );
  }

  if (value === null) {
    return (
      <AppShell nav={nav} topBarEnd={topBar}>
        <SkeletonGroup label="Loading business">
          <SkeletonText lines={3} />
        </SkeletonGroup>
      </AppShell>
    );
  }

  return (
    <BusinessProvider value={value}>
      <AppShell nav={nav} topBarEnd={topBar}>
        <AiUsageProvider businessId={businessId} locale={value.business.locale}>
          {children}
        </AiUsageProvider>
      </AppShell>
    </BusinessProvider>
  );
}
