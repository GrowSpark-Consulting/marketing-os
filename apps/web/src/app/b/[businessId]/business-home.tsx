'use client';

import type { DashboardSummary } from '@marketing-os/contracts';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { toAiUsageState } from '@/components/ai/adapters';
import { AiUsageCard } from '@/components/ai/ai-usage-card';
import { useAiUsage } from '@/components/ai/ai-usage-context';
import { useBusiness } from '@/components/business/business-context';
import { DashboardMetrics } from '@/components/onboarding/dashboard-metrics';
import { NewBusinessDashboard } from '@/components/onboarding/new-business-dashboard';
import type { NextStepsState } from '@/components/onboarding/next-steps-checklist';
import { shouldOpenChat, toNextSteps } from '@/components/onboarding/onboarding-adapter';
import { MODULES } from '@/config/modules';
import { describeError } from '@/lib/api/errors';
import { useApi } from '@/lib/api/hooks';

type SummaryState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; summary: DashboardSummary };

/**
 * Business home: the dashboard summary (D18). While onboarding is in progress, members who can
 * answer (Owner, Admin, Editor) are sent to the chat; Viewers see the dashboard. Metrics are shown
 * once something has happened (`hasActivity`); then the next steps and the AI usage card.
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

  // The month and the day labels follow the timezone the server used for them.
  const timezone = usage.state.status === 'success' ? usage.state.data.timezone : business.timezone;
  return (
    <div className="flex flex-col gap-6">
      <NewBusinessDashboard
        businessName={business.name}
        nextSteps={nextSteps}
        // Each step links only when the member has that step's permission (toNextSteps).
        canAct
        setupFinished={state.status !== 'ready' || state.summary.onboardingStatus === 'finished'}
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
      <AiUsageCard
        state={toAiUsageState(usage.state)}
        onRetry={usage.reload}
        locale={business.locale}
        timezone={timezone}
      />
    </div>
  );
}
