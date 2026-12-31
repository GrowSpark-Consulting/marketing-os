'use client';

import type { LeadFunnelRow, LeadsSeries, MainDashboard } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useId, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { RadioGroup } from '@/components/ui/choice';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cx } from '@/lib/cx';
import { NO_VALUE, formatCalendarDay, formatMoney, formatNumber, formatRate } from '@/lib/format';
import { daysText, highestOf, totalOf } from './model';

type OverTime = MainDashboard['leadsOverTime'];
type Kind = LeadsSeries['kind'];
const many = (count: number, locale: string) =>
  `${formatNumber(count, locale)} ${count === 1 ? 'lead' : 'leads'}`;

/**
 * Leads over time: a small chart for each source, all on the same scale, so nobody has to tell colours apart. The table has every
 * number, for keyboards and screen readers too.
 */
export function LeadsOverTime({ overTime }: { overTime: OverTime }) {
  const headingId = useId();
  const [kind, setKind] = useState<Kind>('source');
  const [asTable, setAsTable] = useState(false);
  const hasCampaigns = overTime.series.some((one) => one.kind === 'campaign');
  const series = overTime.series.filter((one) => one.kind === (hasCampaigns ? kind : 'source'));
  const max = highestOf(series);
  return (
    <Card aria-labelledby={headingId}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id={headingId} className="text-subtitle font-semibold text-fg">
          Leads by {overTime.unit}
        </h2>
        {series.length > 0 && (
          <Button
            size="sm"
            variant="subtle"
            onClick={() => {
              setAsTable(!asTable);
            }}
          >
            {asTable ? 'Show as chart' : 'Show as table'}
          </Button>
        )}
      </div>
      {hasCampaigns && (
        <RadioGroup
          inline
          legend={<span className="sr-only">Show leads by</span>}
          options={[
            { value: 'source', label: 'By source' },
            { value: 'campaign', label: 'By campaign' },
          ]}
          value={kind}
          onChange={setKind}
          hint={kind === 'campaign' ? 'These leads are in their source too.' : undefined}
        />
      )}
      {series.length === 0 ? (
        <p className="mt-2 text-body text-fg-muted">
          No leads in this period. They show here as soon as somebody fills in a form or you add
          them in Contacts.
        </p>
      ) : asTable ? (
        <SeriesTable overTime={overTime} series={series} />
      ) : (
        <div className="mt-3 grid gap-x-6 gap-y-5 sm:grid-cols-2">
          {series.map((one) => (
            <SeriesChart key={one.key} one={one} max={max} overTime={overTime} />
          ))}
        </div>
      )}
    </Card>
  );
}

function SeriesTable({
  overTime: { buckets, unit },
  series,
}: {
  overTime: OverTime;
  series: readonly LeadsSeries[];
}) {
  const { locale } = useBusiness().business;
  return (
    <div className="mt-3 max-h-96 overflow-y-auto">
      <Table caption={`Leads by ${unit}`} hideCaption>
        <TableHeader>
          <TableRow>
            <TableHead>{unit === 'day' ? 'Day' : unit === 'week' ? 'Week' : 'Month'}</TableHead>
            {series.map((one) => (
              <TableHead key={one.key} align="end">
                {one.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {buckets.map((bucket, index) => (
            <TableRow key={bucket.from}>
              <TableCell className="whitespace-nowrap">{daysText(bucket, locale)}</TableCell>
              {series.map((one) => (
                <TableCell key={one.key} align="end">
                  {formatNumber(one.values[index] ?? 0, locale)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function SeriesChart({
  one,
  max,
  overTime: { buckets, unit },
}: {
  one: LeadsSeries;
  max: number;
  overTime: OverTime;
}) {
  const { locale } = useBusiness().business;
  // By its first day, not by position, so that a tooltip never outlives the numbers it was for.
  const [hoveredDay, setHoveredDay] = useState<string | null>(null);
  const hovered = buckets.findIndex(({ from }) => from === hoveredDay);
  const shown = buckets[hovered];
  const total = many(totalOf(one), locale);
  const highest = Math.max(0, ...one.values);
  const peak = buckets[one.values.indexOf(highest)];
  const ends = [buckets[0]?.from, buckets.at(-1)?.to].map((day) =>
    day === undefined ? '' : (formatCalendarDay(day, locale) ?? day),
  );
  return (
    <div className="min-w-0">
      <p className="text-body font-semibold break-words text-fg">{one.label}</p>
      <p className="text-caption text-fg-muted">{total}</p>
      <div className="relative mt-2">
        {shown && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-1 z-10 -translate-y-full rounded-md bg-dark px-2 py-1 text-caption whitespace-nowrap text-white shadow-4"
            style={
              // On the side of the column, so that it never runs off the card.
              hovered < buckets.length / 2
                ? { left: `${String((hovered / buckets.length) * 100)}%` }
                : { right: `${String(((buckets.length - 1 - hovered) / buckets.length) * 100)}%` }
            }
          >
            <span className="font-semibold tabular-nums">
              {many(one.values[hovered] ?? 0, locale)}
            </span>{' '}
            · {daysText(shown, locale)}
          </div>
        )}
        <div
          role="img"
          aria-label={`${one.label}: ${total}, by ${unit}.${peak === undefined ? '' : ` Most: ${formatNumber(highest, locale)}, ${daysText(peak, locale)}.`}`}
          className="flex h-20 items-end gap-0.5 border-b border-stroke"
          onPointerLeave={() => {
            setHoveredDay(null);
          }}
        >
          {buckets.map(({ from }, index) => {
            const value = one.values[index] ?? 0;
            return (
              <div
                key={from}
                // The whole column answers to the pointer, not only the painted part.
                className="flex h-full min-w-0 flex-1 items-end justify-center"
                onPointerEnter={() => {
                  setHoveredDay(from);
                }}
              >
                {value > 0 && (
                  <div
                    className={cx(
                      'w-full max-w-6 rounded-t-[4px]',
                      hovered === index ? 'bg-brand-hover' : 'bg-brand',
                    )}
                    style={{ height: `max(${String((value / max) * 100)}%, 2px)` }}
                  />
                )}
              </div>
            );
          })}
        </div>
        <div
          aria-hidden="true"
          className="mt-1 flex justify-between gap-2 text-caption text-fg-subtle"
        >
          <span>{ends[0]}</span>
          {ends[1] !== ends[0] && <span>{ends[1]}</span>}
        </div>
      </div>
    </div>
  );
}

/** Source or campaign → lead → contacted → customer, with what they paid. */
export function LeadFunnel({
  businessId,
  funnel,
  attribution,
}: {
  businessId: string;
  funnel: MainDashboard['leadFunnel'];
  attribution: MainDashboard['attribution'];
}) {
  const { locale } = useBusiness().business;
  const headingId = useId();
  const { bySource, byCampaign, moreCampaigns } = funnel;
  if (bySource.length === 0 && byCampaign.length === 0) return null;
  return (
    <Card aria-labelledby={headingId} className="flex flex-col gap-4">
      <div>
        <h2 id={headingId} className="text-subtitle font-semibold text-fg">
          Which leads become customers
        </h2>
        <p className="mt-0.5 text-body text-fg-subtle">
          A customer counts for the {attribution === 'last' ? 'last' : 'first'} time they got in
          touch before buying.
        </p>
      </div>
      {bySource.length > 0 && (
        <Table caption="By source" hideCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Source</TableHead>
              <RowHeads />
            </TableRow>
          </TableHeader>
          <TableBody>
            {bySource.map((row) => (
              <TableRow key={row.source ?? 'unknown'}>
                <TableCell>{row.label}</TableCell>
                <RowCells row={row} />
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {byCampaign.length > 0 && (
        <Table caption="By campaign" hideCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Campaign</TableHead>
              <RowHeads />
              <TableHead align="end">Spent</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {byCampaign.map((row) => (
              <TableRow key={row.campaignId}>
                <TableCell>
                  <Link
                    href={`/b/${businessId}/ads/campaigns/${row.campaignId}` as Route}
                    className="font-semibold text-brand hover:text-brand-hover"
                  >
                    {row.name}
                  </Link>
                </TableCell>
                <RowCells row={row} />
                <TableCell align="end">{formatMoney(row.spend, locale)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {moreCampaigns > 0 && (
        <p className="text-body text-fg-muted">
          {formatNumber(moreCampaigns, locale)} more{' '}
          {moreCampaigns === 1 ? 'campaign is' : 'campaigns are'} not listed.
        </p>
      )}
    </Card>
  );
}

function RowHeads() {
  return (
    <>
      <TableHead align="end">Leads</TableHead>
      <TableHead align="end">Contacted</TableHead>
      <TableHead align="end">Customers</TableHead>
      <TableHead align="end">Revenue</TableHead>
    </>
  );
}

function RowCells({ row }: { row: LeadFunnelRow }) {
  const { locale } = useBusiness().business;
  const share = (count: number, rate: number | null) =>
    `${formatNumber(count, locale)}${rate === null ? '' : ` (${formatRate(rate, locale, 1)})`}`;
  return (
    <>
      <TableCell align="end">{formatNumber(row.leads, locale)}</TableCell>
      <TableCell align="end">{share(row.contacted, row.contactedRate)}</TableCell>
      <TableCell align="end">{share(row.customers, row.customerRate)}</TableCell>
      <TableCell align="end">
        {row.revenue.length === 0
          ? NO_VALUE
          : row.revenue.map((money) => (
              <span key={money.currency} className="block">
                {formatMoney(money, locale)}
              </span>
            ))}
      </TableCell>
    </>
  );
}
