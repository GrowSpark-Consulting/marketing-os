'use client';

import type { ApprovalStatus, Campaign } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useState } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { campaignConflictReason, describeError } from '@/lib/api/errors';
import { useContentKey, useEndpoints } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';
import { CampaignPayment } from './campaign-payment';
import { CampaignProgress } from './campaign-progress';
import {
  CAMPAIGN_BADGES,
  DELIVERY_TEXT,
  WHAT_NEXT,
  budgetText,
  isDraftOpenAgain,
  isOnFacebook,
  showsProgress,
} from './campaign-status-model';
import { useCampaign } from './use-campaign';

const LINK = 'font-semibold text-brand hover:text-brand-hover';

const APPROVAL_LABELS: Readonly<Record<ApprovalStatus, string>> = {
  pending: 'Waiting for a decision',
  approved: 'Approved',
  rejected: 'Rejected',
  expired: 'Expired without a decision',
  cancelled: 'Cancelled',
};

export type CampaignStatusProps = {
  businessId: string;
  campaignId: string;
  /** Owner, Admin and Editor (`drafts.write`). The server decides; this only hides buttons. */
  canEdit: boolean;
};

/** What becomes of a submitted campaign: its status, why it stopped, and what can be done now. */
export function CampaignStatus({ businessId, campaignId, canEdit }: CampaignStatusProps) {
  const view = useCampaign(businessId, campaignId);
  const { campaign } = view;
  if (campaign === null) {
    return view.state.status === 'error' ? (
      <PageError message={describeError(view.state.error)} onRetry={view.reload} />
    ) : (
      <PageLoading label="Loading the campaign…" />
    );
  }
  return <Status campaign={campaign} view={view} businessId={businessId} canEdit={canEdit} />;
}

function Status({
  campaign,
  view,
  businessId,
  canEdit,
}: {
  campaign: Campaign;
  view: ReturnType<typeof useCampaign>;
  businessId: string;
  canEdit: boolean;
}) {
  const { business } = useBusiness();
  const reading = usePendingAction();
  const actions = useCampaignActions(businessId, campaign, view);
  const { status, statusText, problem, startsAt, delivery } = campaign;
  const badge = CAMPAIGN_BADGES[status];
  const can = {
    retry: canEdit && campaign.actions.retry,
    remove: canEdit && campaign.actions.deleteCreated,
    recheck: canEdit && campaign.actions.recheckPayment,
  };
  const draftHref = `/b/${businessId}/ads/${campaign.draftId}` as Route;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        className="mb-0"
        title={campaign.name}
        description={`Ad account: ${campaign.adAccount.name} (${campaign.adAccount.externalId})`}
        actions={
          <Button disabled={reading.pending} onClick={() => void reading.run(view.refresh)}>
            {reading.pending ? 'Refreshing…' : 'Refresh'}
          </Button>
        }
      />
      <Card>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={badge.tone}>{badge.label}</Badge>
          {campaign.inProgress && view.pollError === null && (
            <span className="text-caption text-fg-subtle">
              {view.reconnecting
                ? 'Cannot read the status right now. Trying again…'
                : 'This page updates by itself.'}
            </span>
          )}
        </div>
        <div role="status" className="mt-2">
          <h2 className="text-subtitle font-semibold text-fg">{statusText}</h2>
          {status === 'scheduled' && startsAt !== null && (
            <p className="mt-1 text-body text-fg">
              Start: {formatDateTime(startsAt, business)}.
              {campaign.scheduledTaskId !== null &&
                ' It is one of the Scheduled Tasks of this business.'}
            </p>
          )}
          {delivery !== null && (
            <p className="mt-1 text-body text-fg">
              {DELIVERY_TEXT[delivery.status]}{' '}
              <span className="text-fg-subtle">
                Checked {formatDateTime(delivery.checkedAt, business)}.
              </span>
            </p>
          )}
          <p className="mt-1 text-body text-fg-muted">{WHAT_NEXT[status]}</p>
        </div>

        {problem !== null && (
          <div className="mt-3 rounded-md bg-warning-tint p-3 text-body">
            {/* The server says some of them with the same sentence as the status above. */}
            {problem.message !== statusText && (
              <p className="mb-1 break-words text-fg">{problem.message}</p>
            )}
            <p className="font-semibold break-words text-fg">{problem.nextStep}</p>
            {problem.code === 'spend_limit' && <SpendLimitLink businessId={businessId} />}
          </div>
        )}
        {status === 'waiting_for_approval' && campaign.approval !== null && (
          <p className="mt-3 text-body">
            <Link
              href={`/b/${businessId}/approvals?approvalId=${campaign.approval.id}` as Route}
              className={LINK}
            >
              Open the approval
            </Link>
          </p>
        )}
        {isDraftOpenAgain(status) && (
          <p className="mt-3 text-body">
            <Link href={draftHref} className={LINK}>
              Open the draft
            </Link>
          </p>
        )}
        {view.pollError !== null && (
          <p role="alert" className="mt-3 text-body text-danger-fg">
            This page stopped updating. {describeError(view.pollError)}
          </p>
        )}
        {reading.error !== null && (
          <p role="alert" className="mt-3 text-body text-danger-fg">
            {reading.error}
          </p>
        )}
        {actions.error !== null && !actions.asking && (
          <div role="alert" className="mt-3 text-body text-danger-fg">
            {actions.error}
            {actions.overLimit && <SpendLimitLink businessId={businessId} />}
          </div>
        )}
        {(can.retry || can.remove) && (
          <div className="mt-4 flex flex-wrap gap-2">
            {can.retry && (
              <Button
                variant={can.recheck ? 'secondary' : 'primary'}
                disabled={actions.running !== null}
                aria-busy={actions.running === 'retry' || undefined}
                onClick={actions.retry}
              >
                {actions.running === 'retry' ? 'Trying again…' : 'Retry'}
              </Button>
            )}
            {can.remove && (
              <Button disabled={actions.running !== null} onClick={actions.ask}>
                {isOnFacebook(campaign) ? 'Delete what was created' : 'Delete campaign'}
              </Button>
            )}
          </div>
        )}
      </Card>

      {can.recheck && (
        <CampaignPayment
          adAccount={campaign.adAccount}
          busy={actions.running !== null}
          checking={actions.running === 'recheck'}
          notFound={actions.paymentNotFound}
          onCheck={actions.recheck}
        />
      )}
      {showsProgress(campaign) && <CampaignProgress progress={campaign.progress} />}
      <Details campaign={campaign} draftHref={draftHref} />

      <Modal
        open={actions.asking}
        onOpenChange={(open) => {
          if (!open) actions.keep();
        }}
        size="sm"
        title={isOnFacebook(campaign) ? 'Delete what was created?' : 'Delete this campaign?'}
        description={
          status === 'publishing_off' && !isOnFacebook(campaign)
            ? 'Nothing was created on Facebook. Your draft stays, and you can change it and submit it again.'
            : 'The paused campaign is deleted on Facebook. Your draft stays.'
        }
        footer={
          <>
            <Button disabled={actions.running !== null} onClick={actions.keep}>
              Keep it
            </Button>
            <Button
              variant="danger"
              disabled={actions.running !== null}
              aria-busy={actions.running === 'delete' || undefined}
              onClick={actions.remove}
            >
              {actions.running === 'delete' ? 'Deleting…' : 'Delete'}
            </Button>
          </>
        }
      >
        {actions.error !== null && (
          <p role="alert" className="text-body text-danger-fg">
            {actions.error}
          </p>
        )}
      </Modal>
    </div>
  );
}

type Action = 'retry' | 'delete' | 'recheck';

/** Retry, delete and "check again": one at a time, and each shows the campaign the server answers with. */
function useCampaignActions(
  businessId: string,
  campaign: Campaign,
  { show, refresh }: Pick<ReturnType<typeof useCampaign>, 'show' | 'refresh'>,
) {
  const api = useEndpoints(createCampaignsEndpoints);
  const action = usePendingAction();
  const [running, setRunning] = useState<Action | null>(null);
  const [asking, setAsking] = useState(false);
  const [overLimit, setOverLimit] = useState(false);
  const [paymentNotFound, setPaymentNotFound] = useState(false);
  // The same key until the campaign changes: pressing again after a lost answer does nothing twice.
  const keyFor = useContentKey();

  const run = async (name: Action, send: (key: string) => Promise<Campaign>) => {
    const done = await action.run(async () => {
      setRunning(name);
      setOverLimit(false);
      setPaymentNotFound(false);
      try {
        const answer = await send(keyFor([name, campaign.id, campaign.updatedAt]));
        show(answer);
        setPaymentNotFound(name === 'recheck' && answer.status === 'needs_payment_method');
      } catch (error) {
        const reason = campaignConflictReason(error);
        setOverLimit(
          reason === 'monthly_spend_limit_exceeded' || reason === 'monthly_spend_limit_not_set',
        );
        // It may have changed meanwhile, or the answer got lost: show what it is now.
        await refresh().catch(() => undefined);
        throw error;
      } finally {
        setRunning(null);
      }
    });
    if (done && name === 'delete') setAsking(false);
  };

  return {
    running,
    asking,
    overLimit,
    paymentNotFound,
    error: action.error,
    retry: () => void run('retry', (key) => api.retryCampaign(businessId, campaign.id, key)),
    remove: () => void run('delete', (key) => api.deleteCreated(businessId, campaign.id, key)),
    recheck: () => void run('recheck', () => api.recheckPayment(businessId, campaign.id)),
    ask: () => {
      action.clearError();
      setAsking(true);
    },
    keep: () => {
      if (running === null) setAsking(false);
    },
  };
}

function SpendLimitLink({ businessId }: { businessId: string }) {
  return (
    <p className="mt-1">
      <Link href={`/b/${businessId}/settings/connections` as Route} className={LINK}>
        Open the monthly spend limit
      </Link>
    </p>
  );
}

function Details({ campaign, draftHref }: { campaign: Campaign; draftHref: Route }) {
  const { business } = useBusiness();
  const { requestedBy, approval, approvedBy, approvedAt, meta } = campaign;
  const submitter =
    requestedBy.type === 'user'
      ? `by ${requestedBy.name ?? 'a former member'}`
      : `by ${requestedBy.type === 'ai' ? 'the AI' : 'the system'}${
          requestedBy.name === null ? '' : ` for ${requestedBy.name}`
        }`;
  const approved =
    approvedAt === null
      ? approval === null
        ? null
        : APPROVAL_LABELS[approval.status]
      : `${campaign.selfApproved ? 'Approved by submitting it' : 'Approved'}${
          approvedBy?.name ? `, ${approvedBy.name}` : ''
        }, ${formatDateTime(approvedAt, business)}`;
  /** Null: nothing to say. */
  const rows: readonly (readonly [string, string | null])[] = [
    ['Budget', budgetText(campaign, business.locale)],
    [
      'Start',
      campaign.startsAt === null
        ? 'As soon as it is switched on'
        : formatDateTime(campaign.startsAt, business),
    ],
    ['End', campaign.endsAt === null ? 'No end date' : formatDateTime(campaign.endsAt, business)],
    ['Submitted', [formatDateTime(campaign.createdAt, business), submitter].join(', ')],
    ['Note', campaign.reason],
    ['Approval', approved],
    [
      'Switched on',
      campaign.activatedAt === null ? null : formatDateTime(campaign.activatedAt, business),
    ],
    ['Page people are sent to', campaign.destinationUrl],
    ['Campaign ID on Facebook', meta.campaignId],
  ];
  return (
    <Card>
      <CardHeader
        title="Details"
        actions={
          !isDraftOpenAgain(campaign.status) && (
            <Link href={draftHref} className={`text-body ${LINK}`}>
              See what was submitted
            </Link>
          )
        }
      />
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
        {rows.map(
          ([label, value]) =>
            value !== null && (
              <div key={label} className="min-w-0">
                <dt className="text-caption font-semibold text-fg-subtle">{label}</dt>
                <dd className="text-body break-words text-fg">{value}</dd>
              </div>
            ),
        )}
      </dl>
    </Card>
  );
}
