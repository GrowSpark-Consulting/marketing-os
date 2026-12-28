'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { MegaphoneIcon } from '@/components/ui/icons';
import { PageHeader } from '@/components/ui/page-header';
import { TextField } from '@/components/ui/text-field';
import {
  createMetaDashboardEndpoints,
  type DashboardDays,
} from '@/lib/api/endpoints-meta-dashboard';
import { describeServerRefusal } from '@/lib/api/errors';
import { useApiData, useEndpoints } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';
import { DashboardLeads, DashboardMonth } from './dashboard-accounts';
import { DashboardCurrency } from './dashboard-currency';
import { periodProblem } from './dashboard-model';

/** What the campaigns brought in. The numbers are our own copy of Facebook's, read once an hour. */
export function MetaDashboardView({ businessId }: { businessId: string }) {
  const { business } = useBusiness();
  const api = useEndpoints(createMetaDashboardEndpoints);
  /** The days asked for; null: the server's own, the last 30. */
  const [days, setDays] = useState<DashboardDays | null>(null);
  /** What is in the fields while it differs; it is only asked for once it makes sense. */
  const [typed, setTyped] = useState<DashboardDays | null>(null);
  const { state, reload } = useApiData(
    `meta-dashboard:${businessId}:${days?.from ?? ''}:${days?.to ?? ''}`,
    (signal) => api.getDashboard(businessId, days, signal),
  );
  const data = state.status === 'success' ? state.data : null;
  const fields = typed ?? days ?? data?.period ?? { from: '', to: '' };
  const problem = typed === null ? null : periodProblem(typed);
  const change = (part: Partial<DashboardDays>) => {
    const next = { ...fields, ...part };
    setTyped(next);
    if (periodProblem(next) === null) setDays(next);
  };
  const several = (data?.currencies.length ?? 0) > 1;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        className="mb-0"
        title="Meta Ads dashboard"
        description={
          data === null
            ? undefined
            : data.syncedAt === null
              ? 'We read the numbers from Facebook once an hour.'
              : `Updated ${formatDateTime(data.syncedAt, business)}. We read the numbers from Facebook once an hour.`
        }
      />
      <div className="flex flex-wrap items-start gap-3">
        <TextField
          label="From"
          type="date"
          className="w-full sm:w-40"
          value={fields.from}
          onChange={(event) => {
            change({ from: event.target.value });
          }}
        />
        <TextField
          label="To"
          type="date"
          className="w-full sm:w-40"
          value={fields.to}
          error={problem ?? undefined}
          onChange={(event) => {
            change({ to: event.target.value });
          }}
        />
        {(days !== null || typed !== null) && (
          <Button
            size="sm"
            variant="subtle"
            className="sm:mt-7"
            onClick={() => {
              setTyped(null);
              setDays(null);
            }}
          >
            Show the last 30 days
          </Button>
        )}
      </div>
      {state.status === 'loading' && <PageLoading label="Loading the numbers…" />}
      {state.status === 'error' && (
        <PageError message={describeServerRefusal(state.error)} onRetry={reload} />
      )}
      {data !== null && (
        <>
          {/* Never zeros before the first reading: they would be a claim. */}
          {data.currencies.length === 0 || data.syncedAt === null ? (
            <Card>
              <EmptyState
                icon={<MegaphoneIcon />}
                title="No numbers yet"
                description="They show here once a campaign runs and we have read its numbers from Facebook."
                action={
                  <Link
                    href={`/b/${businessId}/ads` as Route}
                    className="text-body font-semibold text-brand hover:text-brand-hover"
                  >
                    Go to your campaigns
                  </Link>
                }
              />
            </Card>
          ) : (
            <>
              {several && (
                <p className="text-body text-fg-muted">
                  Your ad accounts use more than one currency. Each has its own results; nothing is
                  converted or added up between them.
                </p>
              )}
              {data.currencies.map((part) => (
                <DashboardCurrency
                  // An explanation belongs to these days and numbers only.
                  key={`${part.currency}:${data.period.from}:${data.period.to}:${data.syncedAt ?? ''}`}
                  businessId={businessId}
                  period={data.period}
                  part={part}
                  only={!several}
                />
              ))}
            </>
          )}
          <DashboardMonth businessId={businessId} accounts={data.adAccounts} />
          <DashboardLeads businessId={businessId} leads={data.latestLeads} />
        </>
      )}
    </div>
  );
}
