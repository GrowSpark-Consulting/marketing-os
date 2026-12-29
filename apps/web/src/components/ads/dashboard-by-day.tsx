'use client';

import type { MetaDashboardCurrency } from '@marketing-os/contracts';
import { useId, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cx } from '@/lib/cx';
import { formatCalendarDay } from '@/lib/format';
import { columnsOf, metricText, type Column } from './dashboard-model';

type Days = MetaDashboardCurrency['byDay'];

/**
 * Spend and leads over time: a chart each, because they have nothing in common to measure them on. The
 * table has every number of every day, for keyboards and screen readers too.
 */
export function DashboardByDay({ days, currency }: { days: Days; currency: string }) {
  const { locale } = useBusiness().business;
  const headingId = useId();
  const [asTable, setAsTable] = useState(false);
  const dayText = (day: string) => formatCalendarDay(day, locale, { dateStyle: 'medium' }) ?? day;
  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h3 id={headingId} className="text-body font-semibold text-fg">
          Over time
        </h3>
        <Button
          size="sm"
          variant="subtle"
          onClick={() => {
            setAsTable(!asTable);
          }}
        >
          {asTable ? 'Show as chart' : 'Show as table'}
        </Button>
      </div>
      {asTable ? (
        <div className="max-h-96 overflow-y-auto">
          <Table caption="Numbers by day" hideCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Day</TableHead>
                <TableHead align="end">Spent</TableHead>
                <TableHead align="end">Leads</TableHead>
                <TableHead align="end">Cost per lead</TableHead>
                <TableHead align="end">Impressions</TableHead>
                <TableHead align="end">Link clicks</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {days.map((day) => (
                <TableRow key={day.date}>
                  <TableCell className="whitespace-nowrap">{dayText(day.date)}</TableCell>
                  <TableCell align="end">{metricText('spent', day.spent, locale)}</TableCell>
                  <TableCell align="end">{metricText('leads', day.leads, locale)}</TableCell>
                  <TableCell align="end">
                    {metricText('costPerLead', day.costPerLead, locale)}
                  </TableCell>
                  <TableCell align="end">
                    {metricText('impressions', day.impressions, locale)}
                  </TableCell>
                  <TableCell align="end">{metricText('clicks', day.clicks, locale)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div className="grid gap-6 md:grid-cols-2">
          <Columns
            title="Spent"
            {...columnsOf(days, 'spent')}
            text={(amountMinor) => metricText('spent', { amountMinor, currency }, locale)}
          />
          <Columns
            title="Leads"
            {...columnsOf(days, 'leads')}
            text={(value) => metricText('leads', value, locale)}
          />
        </div>
      )}
    </section>
  );
}

function Columns({
  title,
  by,
  columns,
  text,
}: {
  title: string;
  by: 'day' | 'week';
  columns: readonly Column[];
  text: (value: number) => string;
}) {
  const { locale } = useBusiness().business;
  // By its first day, not by position, so that a tooltip never outlives the numbers it was for.
  const [hoveredDay, setHoveredDay] = useState<string | null>(null);
  const max = Math.max(0, ...columns.map(({ value }) => value));
  const peak = max > 0 ? columns.find(({ value }) => value === max) : undefined;
  const [first, last] = [columns[0], columns.at(-1)];
  // "29 Nov" at both ends would say nothing.
  const twoYears = first?.from.slice(0, 4) !== last?.to.slice(0, 4);
  const hovered = columns.findIndex(({ from }) => from === hoveredDay);
  const shown = columns[hovered];
  const label = (day: string | undefined) =>
    day === undefined
      ? ''
      : (formatCalendarDay(day, locale, twoYears ? { dateStyle: 'medium' } : undefined) ?? day);
  const span = ({ from, to }: Column) =>
    from === to ? label(from) : `${label(from)} to ${label(to)}`;
  const highest =
    peak === undefined ? 'Nothing in these days' : `Highest: ${text(max)}, ${span(peak)}`;

  return (
    <div className="min-w-0">
      <p className="text-body text-fg">
        {title} by {by}
      </p>
      <p className="text-caption text-fg-subtle">{highest}</p>
      <div className="relative mt-3">
        {shown && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-1 z-10 -translate-y-full rounded-md bg-dark px-2 py-1 text-caption whitespace-nowrap text-white shadow-4"
            style={
              // On the side of the column, so that it never runs off the card.
              hovered < columns.length / 2
                ? { left: `${String((hovered / columns.length) * 100)}%` }
                : { right: `${String(((columns.length - 1 - hovered) / columns.length) * 100)}%` }
            }
          >
            <span className="font-semibold tabular-nums">{text(shown.value)}</span> · {span(shown)}
          </div>
        )}
        <div
          role="img"
          aria-label={`${title} by ${by}, ${label(first?.from)} to ${label(last?.to)}. ${highest}.`}
          className="flex h-32 items-end gap-0.5 border-b border-stroke"
          onPointerLeave={() => {
            setHoveredDay(null);
          }}
        >
          {columns.map(({ from, value }, index) => (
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
          ))}
        </div>
        <div
          aria-hidden="true"
          className="mt-1 flex justify-between gap-2 text-caption text-fg-subtle"
        >
          <span>{label(first?.from)}</span>
          {last !== first && <span>{label(last?.to)}</span>}
        </div>
      </div>
    </div>
  );
}
