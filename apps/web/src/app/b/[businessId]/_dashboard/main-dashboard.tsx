'use client';

import type { Attribution, MainDashboard } from '@marketing-os/contracts';
import { useState, type ReactNode } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { PageHeader } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { createDashboardEndpoints, type Days } from '@/lib/api/endpoints-dashboard';
import { describeServerRefusal } from '@/lib/api/errors';
import { useApiData, useEndpoints } from '@/lib/api/hooks';
import { MetaBlock, ModuleBlock } from './blocks';
import { ExplainNumberDialog, useExplainNumber } from './explain';
import { Funnel, Headline } from './headline';
import { LeadFunnel, LeadsOverTime } from './leads';
import { PERIODS, daysProblem, daysText, lastDays, type PeriodChoice } from './model';

/** The dashboard as it opens: the last 30 days, the last touch. */
export function useFirstDashboard(businessId: string) {
  const api = useEndpoints(createDashboardEndpoints);
  return useApiData(`main-dashboard:${businessId}`, (signal) =>
    api.getDashboard(businessId, null, 'last', signal),
  );
}

/** Every number of the business for one period, compared with the one before. `actions`: beside the numbers. */
export function MainDashboardView({
  first,
  actions,
}: {
  first: MainDashboard;
  actions: ReactNode;
}) {
  const { business } = useBusiness();
  const { id, name, locale, timezone } = business;
  const api = useEndpoints(createDashboardEndpoints);
  const [choice, setChoice] = useState<PeriodChoice>('30');
  /** The days asked for; null: the last 30. */
  const [days, setDays] = useState<Days | null>(null);
  /** What is in the fields; it is only asked for once it makes sense. */
  const [typed, setTyped] = useState<Days>(first.period);
  const [attribution, setAttribution] = useState<Attribution>('last');

  const opening = days === null && attribution === 'last';
  const other = useApiData(
    opening ? null : `main-dashboard:${id}:${days?.from ?? ''}:${days?.to ?? ''}:${attribution}`,
    (signal) => api.getDashboard(id, days, attribution, signal),
  );
  const state = opening ? ({ status: 'success', data: first } as const) : other.state;
  const data = state.status === 'success' ? state.data : null;

  const choose = (next: PeriodChoice) => {
    setChoice(next);
    if (next === 'custom') {
      const shown = data?.period ?? typed;
      setTyped(shown);
      setDays(shown);
    } else {
      setDays(next === '30' ? null : lastDays(Number(next), timezone, new Date()));
    }
  };
  const type = (part: Partial<Days>) => {
    const next = { ...typed, ...part };
    setTyped(next);
    if (daysProblem(next) === null) setDays(next);
  };
  const problem = choice === 'custom' ? daysProblem(typed) : null;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        className="mb-0"
        title={name}
        description={
          data === null
            ? undefined
            : `${daysText(data.period, locale)}, compared with ${daysText(data.previousPeriod, locale)}`
        }
      />
      <div role="group" aria-label="What to show" className="flex flex-wrap items-start gap-3">
        <Select
          label="Period"
          className="w-full sm:w-44"
          value={choice}
          onChange={(event) => {
            choose(event.target.value as PeriodChoice);
          }}
        >
          {PERIODS.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        {choice === 'custom' && (
          <>
            <TextField
              label="From"
              type="date"
              className="w-full sm:w-40"
              value={typed.from}
              onChange={(event) => {
                type({ from: event.target.value });
              }}
            />
            <TextField
              label="To"
              type="date"
              className="w-full sm:w-40"
              value={typed.to}
              error={problem ?? undefined}
              onChange={(event) => {
                type({ to: event.target.value });
              }}
            />
          </>
        )}
        <Select
          label="A customer counts for"
          className="w-full sm:w-64"
          value={attribution}
          onChange={(event) => {
            setAttribution(event.target.value as Attribution);
          }}
        >
          <option value="last">The last ad or page before buying</option>
          <option value="first">The first ad or page they came from</option>
        </Select>
      </div>

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
        {state.status === 'loading' && (
          <div className="min-w-0 xl:col-span-2">
            <PageLoading label="Loading the numbers…" />
          </div>
        )}
        {state.status === 'error' && (
          <div className="min-w-0 xl:col-span-2">
            <PageError message={describeServerRefusal(state.error)} onRetry={other.reload} />
          </div>
        )}
        {data !== null && (
          // An explanation belongs to these days only.
          <Numbers key={`${data.period.from}:${data.period.to}:${data.attribution}`} data={data}>
            {actions}
          </Numbers>
        )}
        {data === null && <div className="flex min-w-0 flex-col gap-4">{actions}</div>}
      </div>
    </div>
  );
}

/** On a phone: the results, what to do next, then the rest. On a wide screen what to do next stands beside the rest. */
function Numbers({ data, children }: { data: MainDashboard; children: ReactNode }) {
  const { id } = useBusiness().business;
  const explain = useExplainNumber(id, data.period, data.attribution);
  return (
    <>
      <div className="min-w-0 xl:col-span-3">
        <Headline headline={data.headline} explain={explain} />
      </div>
      <div className="flex min-w-0 flex-col gap-4 xl:col-start-3 xl:row-start-2">{children}</div>
      <div className="flex min-w-0 flex-col gap-4 xl:col-span-2 xl:col-start-1 xl:row-start-2">
        <Funnel steps={data.funnel} explain={explain} />
        <LeadsOverTime overTime={data.leadsOverTime} />
        <LeadFunnel businessId={id} funnel={data.leadFunnel} attribution={data.attribution} />
        <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
          <MetaBlock block={data.metaAds} />
          <div className="flex min-w-0 flex-col gap-4">
            {data.modules.map((block) => (
              <ModuleBlock key={block.module} block={block} />
            ))}
          </div>
        </div>
      </div>
      <ExplainNumberDialog explain={explain} />
    </>
  );
}
