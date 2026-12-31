'use client';

import { hasPermission, type FunnelStep, type MainDashboard } from '@marketing-os/contracts';
import { useId } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Card } from '@/components/ui/card';
import { formatNumber, formatRate } from '@/lib/format';
import { ExplainButton, type ExplainNumber } from './explain';
import {
  MEANING_CLASS,
  changeView,
  headlineGroups,
  isEmpty,
  valueText,
  type Meaning,
  type Tile,
} from './model';

function Change({ change, rise }: { change: number | null; rise: Meaning }) {
  const { locale } = useBusiness().business;
  const view = changeView(change, rise, locale);
  if (view === null) return null;
  return (
    <>
      <span className={MEANING_CLASS[view.meaning]}>{view.text}</span>
      {' · '}
    </>
  );
}

function StatTile({ tile, explain }: { tile: Tile; explain: ExplainNumber | null }) {
  const { locale } = useBusiness().business;
  const { label, number, rise } = tile;
  return (
    <div role="group" aria-label={label} className="min-w-0">
      <p className="text-caption font-semibold text-fg-subtle">{label}</p>
      <p className="text-title-3 font-semibold break-words text-fg">
        {valueText(number.value, locale)}
      </p>
      <p className="text-caption text-fg-muted">
        <Change change={number.change} rise={rise} />
        {number.previous === null
          ? 'Not known before'
          : `${valueText(number.previous, locale)} before`}
      </p>
      {explain !== null && !isEmpty(number) && <ExplainButton explain={explain} subject={tile} />}
    </div>
  );
}

/** The numbers that matter most. Money is never added up between currencies: each has its own row. */
export function Headline({
  headline,
  explain,
}: {
  headline: MainDashboard['headline'];
  explain: ExplainNumber;
}) {
  const headingId = useId();
  const canExplain = hasPermission(useBusiness().business.role, 'drafts.write');
  const groups = headlineGroups(headline);
  return (
    <Card aria-labelledby={headingId} className="flex flex-col gap-5">
      <h2 id={headingId} className="text-subtitle font-semibold text-fg">
        Results
      </h2>
      {groups.map(({ title, tiles }) => (
        <div key={title ?? ''} className="flex flex-col gap-3">
          {title !== null && <h3 className="text-body font-semibold text-fg">{title}</h3>}
          <div className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3 xl:grid-cols-6">
            {tiles.map((tile) => (
              <StatTile key={tile.metric} tile={tile} explain={canExplain ? explain : null} />
            ))}
          </div>
        </div>
      ))}
      {groups.length > 1 && (
        <p className="text-caption text-fg-subtle">
          Nothing is converted or added up between currencies.
        </p>
      )}
    </Card>
  );
}

/** From seen to customer. One hue: it is one thing getting smaller, not five things. */
export function Funnel({
  steps,
  explain,
}: {
  steps: readonly FunnelStep[];
  explain: ExplainNumber;
}) {
  const { locale, role } = useBusiness().business;
  const headingId = useId();
  const canExplain = hasPermission(role, 'drafts.write');
  const max = Math.max(1, ...steps.map(({ value }) => value ?? 0));
  return (
    <Card aria-labelledby={headingId}>
      <h2 id={headingId} className="text-subtitle font-semibold text-fg">
        From seen to customer
      </h2>
      <p className="mt-0.5 text-body text-fg-subtle">
        Each step counts what happened in this period. A customer may come from a lead of an earlier
        one, so read the percentages as a guide.
      </p>
      <ol className="mt-4 flex flex-col gap-4">
        {steps.map(({ step, label, value, previous, change, ofPrevious, note }, index) => (
          <li key={step} aria-label={label} className="min-w-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <p className="text-body font-semibold text-fg">{label}</p>
              <p className="text-body font-semibold text-fg tabular-nums">
                {value === null ? 'Not measured yet' : formatNumber(value, locale)}
              </p>
            </div>
            {value !== null && (
              <div aria-hidden="true" className="mt-1 h-3 rounded-e-[4px] bg-surface-hover">
                {value > 0 && (
                  <div
                    className="h-full rounded-e-[4px] bg-brand"
                    style={{ width: `max(${String((value / max) * 100)}%, 2px)` }}
                  />
                )}
              </div>
            )}
            <p className="mt-1 text-caption text-fg-muted">
              {ofPrevious !== null &&
                index > 0 &&
                `${formatRate(ofPrevious, locale, 1)} of the step before · `}
              <Change change={change} rise="better" />
              {previous !== null && `${formatNumber(previous, locale)} before`}
            </p>
            <p className="text-caption text-fg-subtle">{note}</p>
            {canExplain && value !== null && !isEmpty({ value, previous }) && (
              <ExplainButton explain={explain} subject={{ metric: step, label }} />
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}
