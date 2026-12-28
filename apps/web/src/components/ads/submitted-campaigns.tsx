'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { useCallback, useState } from 'react';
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
import {
  CAMPAIGN_BADGES,
  STATUS_OPTIONS,
  budgetText,
  toCampaignStatus,
} from './campaign-status-model';

/** Every submitted campaign, newest first, each leading to its status. */
export function SubmittedCampaigns({ businessId }: { businessId: string }) {
  const { business } = useBusiness();
  const api = useEndpoints(createCampaignsEndpoints);
  const [filter, setFilter] = useState('');
  const status = toCampaignStatus(filter);
  const campaigns = usePagedList(
    `campaigns:${businessId}:${filter}`,
    useCallback(
      (cursor: string | undefined, signal?: AbortSignal) =>
        api.listCampaigns(businessId, { cursor, status }, signal),
      [api, businessId, status],
    ),
  );
  const more = usePendingAction();
  const { state } = campaigns;

  return (
    <section aria-labelledby="submitted-campaigns" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="submitted-campaigns" className="text-subtitle font-semibold text-fg">
          Submitted
        </h2>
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
              <TableHead>Budget</TableHead>
              <TableHead>Start</TableHead>
              <TableHead>Submitted</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {state.data.map((campaign) => (
              <TableRow key={campaign.id}>
                <TableCell>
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
                </TableCell>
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
          onClick={() => void more.run(campaigns.loadMore)}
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
