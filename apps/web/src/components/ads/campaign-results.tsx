'use client';

import type { Campaign, CampaignResults } from '@marketing-os/contracts';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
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
import { useApiData, useEndpoints } from '@/lib/api/hooks';
import { cx } from '@/lib/cx';
import { NO_VALUE, formatDateTime, formatMoney } from '@/lib/format';
import { DELIVERY_LABELS } from './campaign-status-model';
import { ResultDaysFields, useResultDays } from './result-days';

/** Before the first sync, zero would be a claim: Facebook's numbers were not read yet. */
export const hasNumbers = (results: CampaignResults | undefined): results is CampaignResults =>
  results !== undefined && results.syncedAt !== null;

/** The three numbers as cells of a row; dashes until there are any. */
export function ResultCells({ results }: { results: CampaignResults | undefined }) {
  const { locale } = useBusiness().business;
  const shown = hasNumbers(results) ? results : null;
  return (
    <>
      <TableCell className="whitespace-nowrap tabular-nums">
        {shown === null ? NO_VALUE : formatMoney(shown.spent, locale)}
      </TableCell>
      <TableCell className="tabular-nums">
        {shown === null ? NO_VALUE : shown.leads.toLocaleString(locale)}
      </TableCell>
      <TableCell className="whitespace-nowrap tabular-nums">
        {shown === null || shown.costPerLead === null
          ? NO_VALUE
          : formatMoney(shown.costPerLead, locale)}
      </TableCell>
    </>
  );
}

export function ResultHeads() {
  return (
    <>
      <TableHead>Spent</TableHead>
      <TableHead>Leads</TableHead>
      <TableHead>Cost per lead</TableHead>
    </>
  );
}

/** What a campaign that ran brought in, with its ad sets and ads. */
export function CampaignResultsCard({
  businessId,
  campaign,
}: {
  businessId: string;
  campaign: Campaign;
}) {
  const { business } = useBusiness();
  const api = useEndpoints(createCampaignsEndpoints);
  const days = useResultDays();
  const { from = '', to = '' } = days.days;
  // Only the numbers: what the campaign is doing always comes from the page's own reading.
  const { state, reload } = useApiData(
    days.chosen ? `campaign-results:${businessId}:${campaign.id}:${from}:${to}` : null,
    (signal) => api.getCampaign(businessId, campaign.id, signal, days.days),
  );
  const source = !days.chosen ? campaign : state.status === 'success' ? state.data : null;
  const syncedAt = source?.results?.syncedAt ?? null;

  return (
    <Card>
      <CardHeader
        title="Results"
        description={
          source === null
            ? undefined
            : syncedAt === null
              ? 'No numbers yet. We read them from Facebook once an hour.'
              : `Updated ${formatDateTime(syncedAt, business)}. We read them from Facebook once an hour.`
        }
      />
      <div className="flex flex-col gap-4">
        <ResultDaysFields days={days} />
        <p className="text-caption text-fg-subtle">
          Days are in the time zone of the ad account ({campaign.adAccount.timezone}).
        </p>
        {days.chosen && state.status === 'error' && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-body text-danger-fg">
            {describeError(state.error)}
            <Button size="sm" onClick={reload}>
              Try again
            </Button>
          </div>
        )}
        {days.chosen && state.status === 'loading' && (
          <p role="status" className="text-body text-fg-muted">
            Loading the numbers…
          </p>
        )}
        {source !== null && (
          <Table caption="Results of the campaign, its ad sets and ads" hideCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <ResultHeads />
                <TableHead>On Facebook</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell className="font-semibold">Whole campaign</TableCell>
                <ResultCells results={source.results} />
                <TableCell>{source.delivery && DELIVERY_LABELS[source.delivery.status]}</TableCell>
              </TableRow>
              {(source.adSets ?? []).flatMap((adSet) => [
                <PartRow key={adSet.id} kind="Ad set" part={adSet} />,
                ...adSet.ads.map((ad) => <PartRow key={ad.id} kind="Ad" part={ad} />),
              ])}
            </TableBody>
          </Table>
        )}
      </div>
    </Card>
  );
}

type Part = NonNullable<Campaign['adSets']>[number]['ads'][number];

function PartRow({ kind, part }: { kind: 'Ad set' | 'Ad'; part: Part }) {
  return (
    <TableRow>
      <TableCell className={cx('min-w-44', kind === 'Ad' ? 'ps-9' : 'ps-6')}>
        {part.name}
        <span className="block text-caption text-fg-subtle">{kind}</span>
      </TableCell>
      <ResultCells results={part.results} />
      <TableCell>{part.delivery && DELIVERY_LABELS[part.delivery]}</TableCell>
    </TableRow>
  );
}
