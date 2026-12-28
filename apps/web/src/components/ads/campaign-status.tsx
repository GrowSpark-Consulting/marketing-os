'use client';

import { hasPermission, type ApprovalStatus, type Campaign } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { describeError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/format';
import { BudgetDialog } from './budget-dialog';
import { CampaignChange } from './campaign-change';
import { CampaignHold } from './campaign-hold';
import { CampaignPayment } from './campaign-payment';
import { CampaignProgress } from './campaign-progress';
import { CampaignResultsCard } from './campaign-results';
import { CampaignStart } from './campaign-start';
import {
  CAMPAIGN_BADGES,
  DELIVERY_TEXT,
  WHAT_NEXT,
  budgetText,
  isDraftOpenAgain,
  isOnFacebook,
  showsProgress,
} from './campaign-status-model';
import { CampaignWarnings } from './campaign-warnings';
import { SpendLimitLink } from './spend-limit-link';
import { useCampaign } from './use-campaign';
import { useCampaignActions } from './use-campaign-actions';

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
  const { status, statusText, problem, startsAt, delivery, scheduledTaskId } = campaign;
  const { outsideChange = null, hold = null } = campaign;
  const changing = campaign.change?.status === 'in_progress';
  const badge = CAMPAIGN_BADGES[status];
  const can = {
    retry: canEdit && campaign.actions.retry,
    remove: canEdit && campaign.actions.deleteCreated,
    recheck: canEdit && campaign.actions.recheckPayment,
    pause: canEdit && campaign.actions.pause === true,
    // On hold only an Owner or Admin may: the server refuses everyone else.
    resume:
      canEdit &&
      campaign.actions.resume === true &&
      (hold === null || hasPermission(business.role, 'approvals.decide')),
    budget: canEdit && campaign.actions.editBudget === true,
  };
  const draftHref = `/b/${businessId}/ads/${campaign.draftId}` as Route;
  /** Resume switches these on again; one on hold that never ran goes on where it was stopped. */
  const ranBefore = status === 'paused' || status === 'active';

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
      <CampaignWarnings businessId={businessId} warnings={campaign.warnings} />
      <Card>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={badge.tone}>{badge.label}</Badge>
          {outsideChange !== null && <Badge>Changed outside Marketing OS</Badge>}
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
          {status === 'scheduled' && startsAt !== null && scheduledTaskId === null && (
            <p className="mt-1 text-body text-fg">Start: {formatDateTime(startsAt, business)}.</p>
          )}
          {delivery !== null && status !== 'paused' && status !== 'ended' && (
            <p className="mt-1 text-body text-fg">
              {DELIVERY_TEXT[delivery.status]}{' '}
              <span className="text-fg-subtle">
                Checked {formatDateTime(delivery.checkedAt, business)}.
              </span>
            </p>
          )}
          {!changing &&
            hold === null &&
            !(status === 'active' && delivery?.status === 'running') && (
              <p className="mt-1 text-body text-fg-muted">{WHAT_NEXT[status]}</p>
            )}
        </div>
        {status === 'scheduled' && startsAt !== null && scheduledTaskId !== null && (
          <CampaignStart
            // Another start, or one that changed: read again.
            key={`${scheduledTaskId}:${statusText}:${campaign.updatedAt}`}
            businessId={businessId}
            campaignId={campaign.id}
            taskId={scheduledTaskId}
            onHold={hold !== null}
            startsAt={startsAt}
            canEdit={canEdit}
            refresh={view.refresh}
          />
        )}
        {hold !== null && <CampaignHold businessId={businessId} hold={hold} />}
        {status === 'paused' && campaign.pausedReason === 'monthly_limit' && hold === null && (
          <div className="text-body">
            <SpendLimitLink businessId={businessId} />
          </div>
        )}
        <CampaignChange businessId={businessId} campaign={campaign} />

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
        {actions.error !== null && actions.asking === null && (
          <div role="alert" className="mt-3 text-body text-danger-fg">
            {actions.error}
            {actions.overLimit && <SpendLimitLink businessId={businessId} />}
          </div>
        )}
        {Object.values(can).some(Boolean) && (
          <div className="mt-4 flex flex-wrap gap-2 empty:hidden">
            {can.pause && (
              // Not a question first: it stops spending.
              <Button
                variant={campaign.change?.status === 'failed' ? 'danger' : 'primary'}
                disabled={actions.running !== null}
                aria-busy={actions.running === 'pause' || undefined}
                onClick={actions.pause}
              >
                {actions.running === 'pause' ? 'Pausing…' : 'Pause'}
              </Button>
            )}
            {can.resume && (
              <Button
                variant={can.pause ? 'secondary' : 'primary'}
                disabled={actions.running !== null}
                onClick={() => {
                  actions.ask('resume');
                }}
              >
                Resume
              </Button>
            )}
            {can.budget && (
              <Button
                disabled={actions.running !== null}
                onClick={() => {
                  actions.ask('budget');
                }}
              >
                Change the budget
              </Button>
            )}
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
              <Button
                disabled={actions.running !== null}
                onClick={() => {
                  actions.ask('delete');
                }}
              >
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
      {campaign.activatedAt !== null && (
        <CampaignResultsCard businessId={businessId} campaign={campaign} />
      )}
      {showsProgress(campaign) && <CampaignProgress progress={campaign.progress} />}
      <Details campaign={campaign} draftHref={draftHref} />

      <Modal
        open={actions.asking === 'delete'}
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
      <Modal
        open={actions.asking === 'resume'}
        onOpenChange={(open) => {
          if (!open) actions.keep();
        }}
        size="sm"
        title={ranBefore ? 'Switch this campaign on again?' : 'Let this campaign go on?'}
        description={`${
          ranBefore ? 'It spends money again' : 'Once it is switched on, it spends money'
        }: ${budgetText(campaign, business.locale)}. The spend limit, the payment method and the ad are checked first.`}
        footer={
          <>
            <Button disabled={actions.running !== null} onClick={actions.keep}>
              {hold === null ? 'Keep it paused' : 'Keep it on hold'}
            </Button>
            <Button
              variant="primary"
              disabled={actions.running !== null}
              aria-busy={actions.running === 'resume' || undefined}
              onClick={actions.resume}
            >
              {actions.running === 'resume' ? 'Sending…' : 'Resume'}
            </Button>
          </>
        }
      >
        {actions.error !== null && (
          <div role="alert" className="text-body text-danger-fg">
            {actions.error}
            {actions.overLimit && <SpendLimitLink businessId={businessId} />}
          </div>
        )}
      </Modal>
      {actions.asking === 'budget' && (
        <BudgetDialog
          businessId={businessId}
          campaign={campaign}
          mayNeedApproval={!hasPermission(business.role, 'approvals.decide')}
          saving={actions.running === 'budget'}
          error={actions.error}
          overLimit={actions.overLimit}
          onSave={actions.setBudget}
          onClose={actions.keep}
        />
      )}
    </div>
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
