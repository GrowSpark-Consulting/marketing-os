'use client';

import type { AiUsage as AiUsageResponse } from '@marketing-os/contracts';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useApi, useApiData, type DataState } from '@/lib/api/hooks';
import { toAiPausedStatus } from './adapters';
import { AiPausedBanner } from './ai-paused-banner';
import { AllowanceBanner } from './allowance-banner';

export type AiUsageContextValue = {
  /** GET …/ai/usage for the business in the URL. */
  state: DataState<AiUsageResponse>;
  /** Load it again (after AI work finishes). */
  reload: () => void;
};

const AiUsageContext = createContext<AiUsageContextValue | null>(null);

/**
 * Loads the business's AI usage once for every business page and shows the two AI banners above
 * the page: "AI is paused" (from `aiPaused`, or a 503 with reason `ai_paused`) and the 80% / 100%
 * allowance banner (from the server's `level`). A usage load that fails for another reason shows
 * nothing here; the usage card on the business home shows the error and "Try again".
 */
export function AiUsageProvider({
  businessId,
  locale,
  children,
}: {
  businessId: string;
  locale: string;
  children: ReactNode;
}) {
  const api = useApi();
  const usage = useApiData(`ai-usage:${businessId}`, (signal) =>
    api.getAiUsage(businessId, signal),
  );
  const { state, reload } = usage;
  const value = useMemo(() => ({ state, reload }), [state, reload]);
  const data = state.status === 'success' ? state.data : undefined;

  return (
    <AiUsageContext value={value}>
      {toAiPausedStatus(state) === 'paused' && <AiPausedBanner status="paused" className="mb-4" />}
      {data && (
        <AllowanceBanner
          level={data.level}
          percentUsed={data.percentUsed}
          businessId={businessId}
          periodStart={data.periodStart}
          locale={locale}
          className="mb-4"
        />
      )}
      {children}
    </AiUsageContext>
  );
}

/** The AI usage of the current business. Only inside AiUsageProvider (every business page). */
export function useAiUsage(): AiUsageContextValue {
  const value = useContext(AiUsageContext);
  if (value === null) throw new Error('useAiUsage must be used inside AiUsageProvider.');
  return value;
}
