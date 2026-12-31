'use client';

import { BUSINESS_LOCKED_REASON, type BusinessDeletion } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useState } from 'react';
import { AiMessage } from '@/components/ai/ai-message';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { InboxIcon } from '@/components/ui/icons';
import { PageHeader } from '@/components/ui/page-header';
import { createBusinessDeletionEndpoints } from '@/lib/api/endpoints-business-deletion';
import {
  ApiRequestError,
  describeServerRefusal,
  isNotFound,
  needsReverification,
} from '@/lib/api/errors';
import { useApi, useApiData, useEndpoints, useReverifiedAction } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';

/** The 403 every other route of a business answers while its deletion is scheduled (D36). */
export function isBusinessLocked(error: unknown): boolean {
  if (!(error instanceof ApiRequestError) || error.code !== 'FORBIDDEN') return false;
  const { details } = error;
  return (
    typeof details === 'object' &&
    details !== null &&
    'reason' in details &&
    details.reason === BUSINESS_LOCKED_REASON
  );
}

/** The business's own timezone is locked too, so the reader's. */
const inMyTime = (iso: string) =>
  formatDateTime(iso, {
    locale: navigator.language,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });

/**
 * A business that is being deleted: until when, and Cancel for an Owner. The only screen of it that works then, so it needs no
 * business context; `business-frame.tsx` can show it in place of its error (docs/api/a-screens.md).
 */
export function BusinessLocked({ businessId }: { businessId: string }) {
  const { getMe } = useApi();
  const api = useEndpoints(createBusinessDeletionEndpoints);
  const deletion = useApiData(`deletion:${businessId}`, (signal) =>
    api.getDeletion(businessId, signal),
  );
  // Only an Owner's /me still lists a locked business.
  const me = useApiData('me', (signal) => getMe(signal));
  const [cancelled, setCancelled] = useState(false);
  const { state } = deletion;

  if (state.status === 'error') {
    return isNotFound(state.error) ? (
      <EmptyState
        icon={<InboxIcon />}
        titleAs="h1"
        title="You do not have access to this business"
        description="The link may be wrong, the business may be deleted, or you are no longer a member."
        action={<HomeLink />}
      />
    ) : (
      <PageError message={describeServerRefusal(state.error)} onRetry={deletion.reload} />
    );
  }
  if (state.status === 'loading' || me.state.status === 'loading') return <PageLoading />;
  const mine =
    me.state.status === 'success'
      ? me.state.data.businesses.find((b) => b.id === businessId)
      : undefined;
  return (
    <>
      <PageHeader title={mine?.name ?? 'This business'} />
      {state.data.status === 'none' ? (
        <NotDeleted businessId={businessId} cancelled={cancelled} />
      ) : (
        <Scheduled
          businessId={businessId}
          deletion={state.data}
          isOwner={mine?.role === 'owner'}
          onCancelled={() => {
            setCancelled(true);
            deletion.reload();
          }}
        />
      )}
    </>
  );
}

const HomeLink = () => (
  <Link href="/" className="font-semibold text-brand underline">
    Go to my businesses
  </Link>
);

function Scheduled({
  businessId,
  deletion,
  isOwner,
  onCancelled,
}: {
  businessId: string;
  deletion: BusinessDeletion;
  isOwner: boolean;
  onCancelled: () => void;
}) {
  const api = useEndpoints(createBusinessDeletionEndpoints);
  const cancel = useReverifiedAction(api.cancelDeletion);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (deletion.status === 'deleting') {
    return (
      <Card>
        <AiMessage tone="danger" title="This business is being deleted now">
          It is too late to cancel. Owners get an email when it is done.
        </AiMessage>
        <p className="mt-4 text-body">
          <HomeLink />
        </p>
      </Card>
    );
  }

  async function onCancel() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await cancel(businessId);
      onCancelled();
    } catch (caught) {
      setError(
        needsReverification(caught)
          ? 'The deletion is still scheduled. To cancel it, confirm that it is you.'
          : describeServerRefusal(caught),
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <Card className="flex flex-col items-start gap-4">
      <AiMessage tone="warning" title="Deletion scheduled" className="w-full">
        {deletion.dueAt === null
          ? 'Everything in this business will be deleted for good.'
          : `Everything in this business will be deleted for good on ${inMyTime(deletion.dueAt)} (your time).`}
      </AiMessage>
      <ul className="flex list-disc flex-col gap-1 ps-5 text-body text-fg">
        <li>The business is locked: nobody can open or change anything in it.</li>
        <li>
          All ads are being paused and Facebook is disconnected. If Facebook can’t be reached, check
          Ads Manager yourself.
        </li>
      </ul>
      {isOwner ? (
        <>
          <p className="text-body text-fg">
            You can still keep it. The ads stay paused then, and Facebook has to be connected again.
          </p>
          {error !== null && (
            <p role="alert" className="text-body text-danger-fg">
              {error}
            </p>
          )}
          <Button variant="primary" disabled={pending} onClick={() => void onCancel()}>
            {pending ? 'Cancelling…' : 'Cancel the deletion'}
          </Button>
        </>
      ) : (
        <p className="text-body text-fg">Only an Owner can cancel this. Ask them if it is a mistake.</p>
      )}
      <HomeLink />
    </Card>
  );
}

function NotDeleted({ businessId, cancelled }: { businessId: string; cancelled: boolean }) {
  const link = (path: string, text: string) => (
    <Link
      href={`/b/${businessId}${path}` as Route}
      className="font-semibold text-brand underline"
    >
      {text}
    </Link>
  );
  return (
    <Card className="flex flex-col gap-3 text-body text-fg">
      {cancelled ? (
        <div role="status">
          <p className="text-subtitle font-semibold">The deletion is cancelled</p>
          <p>Your business works again. Two things you may want to do now:</p>
          <ul className="mt-2 flex list-disc flex-col gap-1 ps-5">
            <li>{link('/settings/connections', 'Connect Facebook again')}</li>
            <li>{link('/ads', 'Switch your ads on again')}: they stayed paused</li>
          </ul>
        </div>
      ) : (
        <p>This business is not being deleted.</p>
      )}
      <p>{link('', 'Open the business')}</p>
    </Card>
  );
}
