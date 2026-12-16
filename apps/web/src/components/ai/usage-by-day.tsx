'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatCalendarDay, formatCredits } from '@/lib/format';
import { Credits } from './credits';
import { finiteOrNull, type AiUsageDay } from './usage';

export type UsageByDayProps = {
  days: readonly AiUsageDay[];
  locale: string;
};

type Column = { date: string; label: string; longLabel: string; credits: number | null };

/** Valid calendar days only, oldest first. Days are plotted as sent: no day is filled in. */
function toColumns(days: readonly AiUsageDay[], locale: string): Column[] {
  const columns: Column[] = [];
  for (const day of days) {
    const label = formatCalendarDay(day.date, locale);
    const longLabel = formatCalendarDay(day.date, locale, { dateStyle: 'medium' });
    if (label === null || longLabel === null) continue;
    columns.push({ date: day.date, label, longLabel, credits: finiteOrNull(day.credits) });
  }
  return columns.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Credits per day as a column chart, one brand colour (a single series: no legend). Hover shows
 * a day's value; "Show as table" gives every value without hover, for keyboard and screen-reader
 * users, so the tooltip never gates a value.
 */
export function UsageByDay({ days, locale }: UsageByDayProps) {
  const headingId = useId();
  const [view, setView] = useState<'chart' | 'table'>('chart');
  // Tracked by date, not position, so a tooltip never outlives the data it was for.
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const columns = toColumns(days, locale);
  const max = Math.max(0, ...columns.map((c) => c.credits ?? 0));
  const peak = max > 0 ? columns.find((c) => c.credits === max) : undefined;
  const first = columns[0];
  const last = columns.at(-1);
  const credits = (value: number | null) => formatCredits(value ?? Number.NaN, locale);

  const summary =
    peak && first && last
      ? `Credits by day from ${first.longLabel} to ${last.longLabel}. Highest: ${credits(peak.credits)} credits on ${peak.longLabel}.`
      : 'Credits by day.';

  const hovered = columns.findIndex((c) => c.date === hoveredDate);
  const hoveredColumn = hovered === -1 ? undefined : columns[hovered];

  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <div className="flex min-h-7 items-center justify-between gap-3">
        <h3 id={headingId} className="text-body font-semibold text-fg">
          By day
        </h3>
        {columns.length > 0 && (
          <Button
            size="sm"
            variant="subtle"
            onClick={() => {
              setView(view === 'chart' ? 'table' : 'chart');
            }}
          >
            {view === 'chart' ? 'Show as table' : 'Show as chart'}
          </Button>
        )}
      </div>

      {columns.length === 0 ? (
        <p className="mt-2 text-body text-fg-subtle">No daily usage to show.</p>
      ) : view === 'table' ? (
        // A scrolling region must be reachable by keyboard so its rows can be scrolled into view.
        <div
          className="mt-2 max-h-72 overflow-y-auto"
          tabIndex={0}
          role="region"
          aria-label="Credits by day, table"
        >
          <Table caption="Credits by day" hideCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Day</TableHead>
                <TableHead align="end">Credits</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {columns.map((column, index) => (
                // Index too: the server could send a date twice (no contract yet).
                <TableRow key={`${column.date}-${index}`}>
                  <TableCell>{column.longLabel}</TableCell>
                  <TableCell align="end">
                    {column.credits === null ? (
                      <Credits value={null} locale={locale} />
                    ) : (
                      credits(column.credits)
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div className="mt-2">
          {/* Direct label: one number, the peak day. Every other value is in the table view. */}
          <p className="text-caption text-fg-subtle">
            {peak ? (
              <>
                Highest <span className="font-semibold text-fg tabular-nums">{credits(max)}</span>{' '}
                credits on {peak.label}
              </>
            ) : (
              'No credits used on these days'
            )}
          </p>
          <div className="relative mt-2">
            {hoveredColumn && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-1 z-10 -translate-y-full rounded-md bg-dark px-2 py-1 text-caption whitespace-nowrap text-white shadow-4"
                style={
                  // Anchored on the hovered column's side, so it never runs off the card.
                  hovered < columns.length / 2
                    ? { left: `${(hovered / columns.length) * 100}%` }
                    : { right: `${((columns.length - 1 - hovered) / columns.length) * 100}%` }
                }
              >
                {hoveredColumn.credits === null ? (
                  'No value'
                ) : (
                  <>
                    <span className="font-semibold tabular-nums">
                      {credits(hoveredColumn.credits)}
                    </span>{' '}
                    credits
                  </>
                )}{' '}
                · {hoveredColumn.label}
              </div>
            )}
            <div
              role="img"
              aria-label={summary}
              className="flex h-28 items-end gap-0.5 border-b border-stroke"
              onPointerLeave={() => {
                setHoveredDate(null);
              }}
            >
              {columns.map((column, index) => {
                const value = column.credits ?? 0;
                const height = max > 0 ? (Math.max(value, 0) / max) * 100 : 0;
                return (
                  <div
                    key={`${column.date}-${index}`}
                    // The whole column is the hover target, not only the painted bar.
                    className="flex h-full min-w-0 flex-1 items-end justify-center"
                    onPointerEnter={() => {
                      setHoveredDate(column.date);
                    }}
                  >
                    {height > 0 && (
                      <div
                        className={
                          hovered === index
                            ? 'w-full max-w-6 rounded-t-[4px] bg-brand-hover'
                            : 'w-full max-w-6 rounded-t-[4px] bg-brand'
                        }
                        style={{ height: `max(${height}%, 2px)` }}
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
              <span>{first?.label}</span>
              {last && last !== first && <span>{last.label}</span>}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
