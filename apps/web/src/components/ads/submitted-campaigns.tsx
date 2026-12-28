'use client';

import { hasPermission, type CampaignSummary } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { MegaphoneIcon } from '@/components/ui/icons';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { describeError } from '@/lib/api/errors';
import { useEndpoints, usePagedList } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';
import { ResultCells, ResultHeads, hasNumbers } from './campaign-results';
import {
  CAMPAIGN_BADGES,
  CHANGE_FAILED,
  CHANGING,
  STATUS_OPTIONS,
  budgetText,
  toCampaignStatus,
} from './campaign-status-model';
import { CampaignWarnings } from './campaign-warnings';
import { PauseAll } from './pause-all';
import { ResultDaysFields, useResultDays } from './result-days';
import { CAMPAIGN_POLL_MS } from './use-campaign';

/** Every submitted campaign with its numbers, newest first, each leading to its status. */
export function SubmittedCampaigns({ businessId }: { businessId: string }) {
  const { business } = useBusiness();
  const api = useEndpoints(createCampaignsEndpoints);
  const [filter, setFilter] = useState('');
  const status = toCampaignStatus(filter);
  const days = useResultDays();
  const { from, to } = days.days;
  const listKey = `campaigns:${businessId}:${filter}:${from ?? ''}:${to ?? ''}`;
  const campaigns = usePagedList(
    listKey,
    useCallback(
      (cursor: string | undefined, signal?: AbortSignal) =>
        api.listCampaigns(businessId, { cursor, status, from, to }, signal),
      [api, businessId, status, from, to],
    ),
  );
  const more = usePendingAction();
  const { state, first, reload } = campaigns;
  const nothingYet = status === undefined && first?.data.length === 0;
  /** The list with more pages on screen; reading it again would close them. */
  const [longList, setLongList] = useState<string | null>(null);
  const moving = first?.data.some(({ inProgress }) => inProgress) === true && longList !== listKey;
  useEffect(() => {
    if (!moving) return;
    const timer = window.setTimeout(reload, CAMPAIGN_POLL_MS);
    return () => {
      window.clearTimeout(timer);
    };
    // `first` is new after every read: that plans the next one.
  }, [moving, first, reload]);

  return (
    <section aria-labelledby="submitted-campaigns" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="submitted-campaigns" className="text-subtitle font-semibold text-fg">
          Submitted
        </h2>
        {/* Also while the list cannot be read: this is the brake. */}
        {hasPermission(business.role, 'approvals.decide') && !nothingYet && (
          <PauseAll
            businessId={businessId}
            onDone={() => {
              setLongList(null);
              reload();
            }}
          />
        )}
      </div>
      <CampaignWarnings businessId={businessId} warnings={first?.warnings} />
      <div className="flex flex-wrap items-start gap-3">
        <Select
          label="Status"
          className="w-full sm:w-56"
          value={filter}
          onChange={(event) => {
            more.clearError();
            setFilter(event.target.value);
          }}
        >
          {STATUS_OPTIONS.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        <ResultDaysFields days={days} />
      </div>
      {state.status === 'loading' && <PageLoading label="Loading the submitted campaigns…" />}
      {state.status === 'error' && (
        <PageError message={describeError(state.error)} onRetry={campaigns.reload} />
      )}
      {state.status === 'success' && state.data.length === 0 && (
        <Card>
          <EmptyState
            icon={<MegaphoneIcon />}
            title={status === undefined ? 'Nothing submitted yet' : 'No campaign has this status'}
            description={
              status === undefined
                ? 'A campaign shows here once its draft is submitted.'
                : 'Choose another status to see your other campaigns.'
            }
          />
        </Card>
      )}
      {state.status === 'success' && state.data.length > 0 && (
        <Table caption="Submitted campaigns" hideCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Campaign</TableHead>
              <TableHead>Status</TableHead>
              <ResultHeads />
              <TableHead>Budget</TableHead>
              <TableHead>Start</TableHead>
              <TableHead>Submitted</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {state.data.map((campaign) => (
              <TableRow key={campaign.id}>
                <TableCell className="min-w-44">
                  <Link
                    href={`/b/${businessId}/ads/campaigns/${campaign.id}` as Route}
                    className="font-semibold text-brand hover:text-brand-hover"
                  >
                    {campaign.name}
                  </Link>
                  <span className="block text-caption text-fg-subtle">
                    {campaign.adAccount.name}
                  </span>
                </TableCell>
                <TableCell className="min-w-56">
                  <Badge tone={CAMPAIGN_BADGES[campaign.status].tone}>
                    {CAMPAIGN_BADGES[campaign.status].label}
                  </Badge>
                  <span className="mt-0.5 block text-caption text-fg-subtle">
                    {campaign.statusText}
                  </span>
                  <RowNotes campaign={campaign} />
                </TableCell>
                <ResultCells results={campaign.results} />
                <TableCell>{budgetText(campaign, business.locale)}</TableCell>
                <TableCell>
                  {campaign.startsAt === null
                    ? 'At once'
                    : formatDateTime(campaign.startsAt, business)}
                </TableCell>
                <TableCell>{formatDateTime(campaign.createdAt, business)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {campaigns.hasMore && (
        <Button
          className="self-start"
          disabled={more.pending}
          onClick={() => {
            setLongList(listKey);
            void more.run(campaigns.loadMore);
          }}
        >
          {more.pending ? 'Loading…' : 'Show more submitted campaigns'}
        </Button>
      )}
      {more.error !== null && (
        <p role="alert" className="text-body text-danger-fg">
          {more.error}
        </p>
      )}
    </section>
  );
}

/** What else to know about a campaign in the list; its page has the details. */
function RowNotes({ campaign }: { campaign: CampaignSummary }) {
  const { business } = useBusiness();
  const { status, change, results } = campaign;
  const { hold = null, pendingApproval = null, outsideChange = null } = campaign;
  const ran = status === 'active' || status === 'paused' || status === 'ended';
  return (
    <span className="mt-1 flex flex-col items-start gap-1 text-caption">
      {hold !== null && <Badge tone="warning">On hold</Badge>}
      {change?.status === 'in_progress' && <Badge tone="brand">{CHANGING[change.kind]}</Badge>}
      {change?.status === 'failed' && (
        <span
          className={change.kind === 'pause' ? 'font-semibold text-danger-fg' : 'text-warning-fg'}
        >
          {CHANGE_FAILED[change.kind]}
        </span>
      )}
      {pendingApproval !== null && <Badge tone="warning">A change waits for approval</Badge>}
      {outsideChange !== null && <Badge>Changed outside Marketing OS</Badge>}
      {ran && (
        <span className="text-fg-subtle">
          {hasNumbers(results) && results.syncedAt !== null
            ? `Numbers from ${formatDateTime(results.syncedAt, business)}`
            : 'No numbers yet'}
        </span>
      )}
    </span>
  );
}
