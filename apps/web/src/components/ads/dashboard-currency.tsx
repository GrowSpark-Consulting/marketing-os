'use client';

import {
  hasPermission,
  type MetaDashboard,
  type MetaDashboardCampaign,
  type MetaDashboardCurrency,
} from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useId } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatNumber } from '@/lib/format';
import { CAMPAIGN_BADGES } from './campaign-status-model';
import { DashboardByDay } from './dashboard-by-day';
import { ExplainDialog, useExplain } from './dashboard-explain';
import { CAMPAIGN_PACE, METRICS, changeView, metricText } from './dashboard-model';

const LINK = 'font-semibold text-brand hover:text-brand-hover';
const MEANING_CLASS = {
  better: 'text-success',
  worse: 'text-danger-fg',
  neutral: 'text-fg-muted',
} as const;

/** Everything in one currency. Another currency has its own part: nothing is converted or added up. */
export function DashboardCurrency({
  businessId,
  period,
  part,
  only,
}: {
  businessId: string;
  period: MetaDashboard['period'];
  part: MetaDashboardCurrency;
  /** There is no part in another currency. */
  only: boolean;
}) {
  const { business } = useBusiness();
  const { locale, role } = business;
  const headingId = useId();
  const explain = useExplain(businessId, period, only ? null : part.currency);
  // The server refuses a Viewer as well.
  const canExplain = hasPermission(role, 'drafts.write');

  return (
    <Card aria-labelledby={headingId} className="flex flex-col gap-6">
      <div>
        <h2 id={headingId} className="text-subtitle font-semibold text-fg">
          {only ? 'Results' : `Results in ${part.currency}`}
        </h2>
        <p className="mt-0.5 text-body text-fg-subtle">
          Campaigns made in Marketing OS, compared with as many days right before.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-5 sm:gap-x-6 lg:grid-cols-3">
        {METRICS.map((item) => {
          const { metric, label } = item;
          const change = changeView(metric, part.change[metric], locale);
          const before = part.previous[metric];
          return (
            <div key={metric} role="group" aria-label={label} className="min-w-0">
              <p className="text-caption font-semibold text-fg-subtle">{label}</p>
              <p className="text-title-3 font-semibold break-words text-fg tabular-nums">
                {metricText(metric, part.totals[metric], locale)}
              </p>
              <p className="text-caption text-fg-muted">
                {change !== null && (
                  <>
                    {/* The word too: a colour alone says nothing to some people. */}
                    <span className={MEANING_CLASS[change.meaning]}>
                      {change.text}
                      {change.meaning !== 'neutral' && ` (${change.meaning})`}
                    </span>
                    {' · '}
                  </>
                )}
                {before === null
                  ? 'Not known before'
                  : `${metricText(metric, before, locale)} before`}
              </p>
              {canExplain && (
                <Button
                  size="sm"
                  variant="subtle"
                  className="-ms-3 mt-0.5"
                  aria-label={`Explain ${label}`}
                  disabled={explain.pending}
                  onClick={() => {
                    explain.ask(item);
                  }}
                >
                  Explain
                </Button>
              )}
            </div>
          );
        })}
      </div>
      <ExplainDialog explain={explain} />
      <DashboardByDay days={part.byDay} currency={part.currency} />
      <BestAndWorst businessId={businessId} part={part} />
      <Campaigns businessId={businessId} part={part} />
    </Card>
  );
}

function BestAndWorst({ businessId, part }: { businessId: string; part: MetaDashboardCurrency }) {
  const { locale } = useBusiness().business;
  const { best, worst, bestWorstNote } = part;
  return (
    <div role="group" aria-label="Best and worst campaign">
      <h3 className="text-body font-semibold text-fg">Best and worst by cost per lead</h3>
      <dl className="mt-1 grid gap-x-6 gap-y-3 text-body sm:grid-cols-2">
        {(
          [
            ['Best', best],
            ['Worst', worst],
          ] as const
        ).map(
          ([label, campaign]) =>
            campaign !== null && (
              <div key={label} className="min-w-0">
                <dt className="text-caption font-semibold text-fg-subtle">{label}</dt>
                <dd className="break-words text-fg">
                  <Link
                    href={`/b/${businessId}/ads/campaigns/${campaign.campaignId}` as Route}
                    className={LINK}
                  >
                    {campaign.name}
                  </Link>
                  <span className="block text-fg-muted tabular-nums">
                    {metricText('costPerLead', campaign.costPerLead, locale)} per lead,{' '}
                    {formatNumber(campaign.leads, locale)} leads
                  </span>
                </dd>
              </div>
            ),
        )}
      </dl>
      {bestWorstNote !== null && <p className="mt-1 text-body text-fg-muted">{bestWorstNote}</p>}
    </div>
  );
}

function Campaigns({ businessId, part }: { businessId: string; part: MetaDashboardCurrency }) {
  const { locale } = useBusiness().business;
  const { campaigns, moreCampaigns } = part;
  if (campaigns.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h3 className="text-body font-semibold text-fg">Campaigns</h3>
      <Table caption={`Campaigns in ${part.currency}, the most spent first`} hideCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Campaign</TableHead>
            <TableHead align="end">Spent</TableHead>
            <TableHead align="end">Leads</TableHead>
            <TableHead align="end">Cost per lead</TableHead>
            <TableHead align="end">Impressions</TableHead>
            <TableHead align="end">Link clicks</TableHead>
            <TableHead align="end">Link CTR</TableHead>
            <TableHead>Spending since the start</TableHead>
            <TableHead align="end">Frequency, 7 days</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {campaigns.map((campaign) => (
            <TableRow key={campaign.campaignId}>
              <TableCell className="min-w-64">
                <Link
                  href={`/b/${businessId}/ads/campaigns/${campaign.campaignId}` as Route}
                  className={LINK}
                >
                  {campaign.name}
                </Link>
                <span className="mt-1 block">
                  <Badge tone={CAMPAIGN_BADGES[campaign.status].tone}>
                    {CAMPAIGN_BADGES[campaign.status].label}
                  </Badge>
                </span>
                {campaign.fatigue !== null && (
                  <span className="mt-2 block rounded-md bg-warning-tint p-2 text-caption text-fg">
                    {campaign.fatigue.message}{' '}
                    <span className="font-semibold">{campaign.fatigue.nextStep}</span>
                  </span>
                )}
              </TableCell>
              {(['spent', 'leads', 'costPerLead', 'impressions', 'clicks', 'ctr'] as const).map(
                (metric) => (
                  <TableCell key={metric} align="end">
                    {metricText(metric, campaign[metric], locale)}
                  </TableCell>
                ),
              )}
              <TableCell className="min-w-44">
                <Pacing pacing={campaign.pacing} />
              </TableCell>
              <TableCell align="end">
                {metricText('dailyFrequency', campaign.frequencyLast7Days, locale)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {moreCampaigns > 0 && (
        <p className="text-caption text-fg-subtle">
          {formatNumber(moreCampaigns, locale)} more that spent less. They count in the numbers
          above.
        </p>
      )}
    </div>
  );
}

function Pacing({ pacing }: { pacing: MetaDashboardCampaign['pacing'] }) {
  const { locale } = useBusiness().business;
  if (pacing === null) return metricText('spent', null, locale);
  const { label, tone } = CAMPAIGN_PACE[pacing.pace];
  return (
    <>
      <Badge tone={tone}>{label}</Badge>
      <span className="mt-1 block text-caption text-fg-subtle tabular-nums">
        {metricText('spent', pacing.spent, locale)} of{' '}
        {metricText('spent', pacing.expected, locale)} expected by now
      </span>
    </>
  );
}
