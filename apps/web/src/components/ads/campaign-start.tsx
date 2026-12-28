'use client';

import type { Campaign, ScheduledTask } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useState } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { campaignConflictReason, describeError } from '@/lib/api/errors';
import { useApiData, useContentKey, useEndpoints } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';

/**
 * The start of a scheduled campaign. There is no Scheduled Tasks screen yet, so a paused one can be let go
 * on from here, but not while the campaign is on hold ("Pause all"): that is lifted only by resuming the
 * campaign itself (D31).
 */
export function CampaignStart({
  businessId,
  campaignId,
  taskId,
  startsAt,
  onHold,
  canEdit,
  refresh,
}: {
  businessId: string;
  campaignId: string;
  taskId: string;
  startsAt: NonNullable<Campaign['startsAt']>;
  onHold: boolean;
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
  const [refusedOnHold, setRefusedOnHold] = useState(false);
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
      {paused && approvalId === undefined && canEdit && !onHold && (
        <Button
          className="mt-2"
          disabled={resuming.pending}
          onClick={() =>
            void resuming.run(async () => {
              setRefusedOnHold(false);
              try {
                setLatest(
                  await api.resumeStart(businessId, task.id, keyFor([task.id, task.updatedAt])),
                );
              } catch (error) {
                if (campaignConflictReason(error) === 'campaign_on_hold') {
                  setRefusedOnHold(true);
                  // Put on hold meanwhile: the page then shows the hold, with its own Resume.
                  await refresh().catch(() => undefined);
                }
                throw error;
              }
              // The start is resumed already; the page only shows what follows from it.
              await refresh().catch(() => undefined);
            })
          }
        >
          {resuming.pending ? 'Resuming…' : 'Resume the start'}
        </Button>
      )}
      {resuming.error !== null && (
        <div role="alert" className="mt-1 text-danger-fg">
          <p>{resuming.error}</p>
          {refusedOnHold && (
            <Link
              href={`/b/${businessId}/ads/campaigns/${campaignId}` as Route}
              className="font-semibold text-brand hover:text-brand-hover"
            >
              Open the campaign
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
