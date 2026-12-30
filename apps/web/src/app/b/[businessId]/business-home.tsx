'use client';

import type { DashboardSummary } from '@marketing-os/contracts';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { toAiUsageState } from '@/components/ai/adapters';
import { AiUsageCard } from '@/components/ai/ai-usage-card';
import { useAiUsage } from '@/components/ai/ai-usage-context';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { DashboardMetrics } from '@/components/onboarding/dashboard-metrics';
import { NewBusinessDashboard } from '@/components/onboarding/new-business-dashboard';
import {
  NextStepsChecklist,
  type NextStepsState,
} from '@/components/onboarding/next-steps-checklist';
import { shouldOpenChat, toNextSteps } from '@/components/onboarding/onboarding-adapter';
import { MODULES } from '@/config/modules';
import { createDashboardEndpoints } from '@/lib/api/endpoints-dashboard';
import { describeError, describeServerRefusal } from '@/lib/api/errors';
import { useApi, useApiData, useEndpoints } from '@/lib/api/hooks';
import { ActionArea } from './_dashboard/actions';
import { MainDashboardView, useFirstDashboard } from './_dashboard/main-dashboard';

type SummaryState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; summary: DashboardSummary };

/**
 * Business home: the dashboard summary (D18). While onboarding is in progress, members who can
 * answer (Owner, Admin, Editor) are sent to the chat; Viewers see the dashboard.
 *
 * Once there is a lead, a customer or a number from Facebook: the main dashboard (Week 8, D46), with the setup steps that are left
 * beside it. Until then the new-business dashboard, which guides the setup.
 */
export function BusinessHome() {
  const { business } = useBusiness();
  const usage = useAiUsage();
  const api = useApi();
  const router = useRouter();
  const [state, setState] = useState<SummaryState>({ status: 'loading' });

  const fetchSummary = useCallback(
    async (signal?: AbortSignal): Promise<SummaryState> => {
      try {
        return { status: 'ready', summary: await api.getDashboardSummary(business.id, signal) };
      } catch (error) {
        return { status: 'error', message: describeError(error) };
      }
    },
    [api, business.id],
  );

  const show = useCallback(
    (next: SummaryState) => {
      if (next.status === 'ready' && shouldOpenChat(next.summary, business.role)) {
        router.replace(`/b/${business.id}/onboarding` as Route);
        return;
      }
      setState(next);
    },
    [business.id, business.role, router],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchSummary(controller.signal).then((next) => {
      if (!controller.signal.aborted) show(next);
    });
    return () => {
      controller.abort();
    };
  }, [fetchSummary, show]);

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    void fetchSummary().then(show);
  }, [fetchSummary, show]);

  const nextSteps: NextStepsState =
    state.status === 'ready'
      ? { status: 'ready', steps: toNextSteps(state.summary, business.id, business.role) }
      : state.status === 'error'
        ? { status: 'error', message: state.message, onRetry: retry }
        : { status: 'loading' };

  const dashboard = useFirstDashboard(business.id);
  const dashboardApi = useEndpoints(createDashboardEndpoints);
  const actions = useApiData(`dashboard-actions:${business.id}`, (signal) =>
    dashboardApi.getActions(business.id, signal),
  );
  const results = dashboard.state.status === 'success' ? dashboard.state.data : null;
  const setupLeft = nextSteps.status === 'ready' && nextSteps.steps.some((step) => !step.done);

  // The month and the day labels follow the timezone the server used for them.
  const timezone = usage.state.status === 'success' ? usage.state.data.timezone : business.timezone;
  const showActions = (quiet: boolean) => (
    <ActionArea state={actions.state} onRetry={actions.reload} quiet={quiet} />
  );
  return (
    <div className="flex flex-col gap-6">
      {state.status === 'loading' ||
      (state.status === 'ready' && dashboard.state.status === 'loading') ? (
        <PageLoading label="Loading your dashboard…" />
      ) : results?.hasData === true ? (
        <MainDashboardView
          first={results}
          actions={
            <>
              {showActions(false)}
              {(setupLeft || nextSteps.status === 'error') && (
                <NextStepsChecklist state={nextSteps} canAct />
              )}
            </>
          }
        />
      ) : (
        <>
          <NewBusinessDashboard
            businessName={business.name}
            nextSteps={nextSteps}
            // Each step links only when the member has that step's permission (toNextSteps).
            canAct
            setupFinished={
              state.status !== 'ready' || state.summary.onboardingStatus === 'finished'
            }
            results={
              state.status === 'ready' && state.summary.hasActivity ? (
                <DashboardMetrics metrics={state.summary.metrics} locale={business.locale} />
              ) : undefined
            }
            modules={MODULES.map((module) => ({
              id: module.id,
              name: module.name,
              description: `Module ${String(module.priority)}`,
            }))}
          />
          {dashboard.state.status === 'error' && (
            <PageError
              message={describeServerRefusal(dashboard.state.error)}
              onRetry={dashboard.reload}
            />
          )}
          {showActions(true)}
        </>
      )}
      <div id="ai-usage">
        <AiUsageCard
          state={toAiUsageState(usage.state)}
          onRetry={usage.reload}
          locale={business.locale}
          timezone={timezone}
        />
      </div>
    </div>
  );
}
