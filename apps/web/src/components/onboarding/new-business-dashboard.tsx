import type { Route } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ChartIcon } from '@/components/ui/icons';
import { NextStepsChecklist, type NextStepsState } from './next-steps-checklist';

export type DashboardModuleLink = {
  id: string;
  name: string;
  description?: string | undefined;
  /** Omitted: the module's screen is not built yet, shown as "Coming soon". */
  href?: string | undefined;
};

export type NewBusinessDashboardProps = {
  businessName: string;
  nextSteps: NextStepsState;
  modules: readonly DashboardModuleLink[];
  /** Members who can change the business see the next-step links. */
  canAct: boolean;
  /** h1 on the dashboard page; h2 when shown inside another page (the /design review). */
  headingLevel?: 'h1' | 'h2' | undefined;
  /** False while onboarding is still in progress (a Viewer's dashboard). Default true. */
  setupFinished?: boolean | undefined;
  /** The metrics, once something has happened; omitted: "Nothing to report yet". */
  results?: ReactNode;
};

/**
 * The empty dashboard for a newly onboarded business (V1 plan; Week 2 Backend Plan day 10). It
 * shows only what is real: the welcome, the next-steps checklist from the server and links to the
 * modules. No metrics are drawn, not even zeros: nothing has run yet, so there is nothing to measure.
 */
export function NewBusinessDashboard({
  businessName,
  nextSteps,
  modules,
  canAct,
  headingLevel = 'h1',
  setupFinished = true,
  results,
}: NewBusinessDashboardProps) {
  const Heading = headingLevel;
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <Heading className="text-title-2 font-semibold text-fg">Welcome, {businessName}</Heading>
        <p className="max-w-prose text-body text-fg-subtle">
          {setupFinished
            ? 'Your Business Brain is set up. Start with the next steps below; results appear here once your first campaign, post or page is live.'
            : 'Setting up this business is not finished yet. The next steps below show what is left; results appear here once your first campaign, post or page is live.'}
        </p>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <NextStepsChecklist state={nextSteps} canAct={canAct} className="lg:col-span-2" />
        <Card>
          <CardHeader title="Results" />
          {results ?? (
            <EmptyState
              className="py-6"
              icon={<ChartIcon />}
              title="Nothing to report yet"
              description="Leads, campaigns and website visits show up here after you start. Nothing has run yet."
            />
          )}
        </Card>
      </div>

      <section aria-labelledby="dashboard-modules" className="flex flex-col gap-3">
        <h2 id="dashboard-modules" className="text-subtitle font-semibold text-fg">
          Your modules
        </h2>
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {modules.map((module) => (
            <li key={module.id}>
              {module.href ? (
                <Link
                  // Built by the caller from config; typed routes cannot check a runtime string.
                  href={module.href as Route}
                  className="flex h-full flex-col gap-1 rounded-lg border border-stroke-strong bg-surface p-4 hover:border-brand hover:bg-brand-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                >
                  <span className="text-body font-semibold text-fg">{module.name}</span>
                  {module.description && (
                    <span className="text-caption text-fg-subtle">{module.description}</span>
                  )}
                </Link>
              ) : (
                <div className="flex h-full flex-col gap-1 rounded-lg border border-stroke bg-surface-subtle p-4">
                  <span className="flex flex-wrap items-center justify-between gap-2 text-body font-semibold text-fg">
                    {module.name}
                    <Badge>Coming soon</Badge>
                  </span>
                  {module.description && (
                    <span className="text-caption text-fg-subtle">{module.description}</span>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
