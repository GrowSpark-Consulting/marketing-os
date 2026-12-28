'use client';

import type { Campaign, ScheduledTask } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useState } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { describeError } from '@/lib/api/errors';
import { useApiData, useContentKey, useEndpoints } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';

/**
 * The start of a scheduled campaign. "Pause all" pauses it too, and there is no Scheduled Tasks screen
 * yet, so it can be let go on from here.
 */
export function CampaignStart({
  businessId,
  taskId,
  startsAt,
  canEdit,
  refresh,
}: {
  businessId: string;
  taskId: string;
  startsAt: NonNullable<Campaign['startsAt']>;
  canEdit: boolean;
  /** Reads the campaign again. */
  refresh: () => Promise<void>;
}) {
  const { business } = useBusiness();
  const api = useEndpoints(createCampaignsEndpoints);
  const { state } = useApiData(`campaign-start:${businessId}:${taskId}`, (signal) =>
    api.getStart(businessId, taskId, signal),
  );
  const [latest, setLatest] = useState<ScheduledTask | null>(null);
  const resuming = usePendingAction();
  const keyFor = useContentKey();
  const task = latest ?? (state.status === 'success' ? state.data : null);
  const paused = task?.status === 'paused';
  const approvalId = task?.pendingChange?.approvalId;

  return (
    <div className="mt-1 text-body text-fg">
      <p>
        Start: {formatDateTime(startsAt, business)}.
        {paused
          ? ' This start is paused: the campaign does not start until it is resumed.'
          : ' It is one of the Scheduled Tasks of this business.'}
      </p>
      {task === null && state.status === 'error' && (
        <p role="alert" className="mt-1 text-danger-fg">
          We could not read whether this start is paused. {describeError(state.error)}
        </p>
      )}
      {approvalId !== undefined && (
        <p className="mt-1">
          The start waits for an Owner or Admin.{' '}
          <Link
            href={`/b/${businessId}/approvals?approvalId=${approvalId}` as Route}
            className="font-semibold text-brand hover:text-brand-hover"
          >
            Open the approval
          </Link>
        </p>
      )}
      {paused && approvalId === undefined && canEdit && (
        <Button
          className="mt-2"
          disabled={resuming.pending}
          onClick={() =>
            void resuming.run(async () => {
              setLatest(
                await api.resumeStart(businessId, task.id, keyFor([task.id, task.updatedAt])),
              );
              // The start is resumed already; the page only shows what follows from it.
              await refresh().catch(() => undefined);
            })
          }
        >
          {resuming.pending ? 'Resuming…' : 'Resume the start'}
        </Button>
      )}
      {resuming.error !== null && (
        <p role="alert" className="mt-1 text-danger-fg">
          {resuming.error}
        </p>
      )}
    </div>
  );
}
