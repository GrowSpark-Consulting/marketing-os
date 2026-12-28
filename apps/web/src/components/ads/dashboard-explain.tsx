'use client';

import type { MetaDashboard, MetaMetricExplanation } from '@marketing-os/contracts';
import { useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { createMetaDashboardEndpoints } from '@/lib/api/endpoints-meta-dashboard';
import { describeServerRefusal } from '@/lib/api/errors';
import { useEndpoints } from '@/lib/api/hooks';
import { formatCredits, formatDateTime } from '@/lib/format';
import type { METRICS } from './dashboard-model';
import { useAiRequest } from './use-ai-request';

type Metric = (typeof METRICS)[number];

/**
 * Asks the AI what is behind a number: only when `ask` is called from a click, because it uses credits.
 * `currency` is null while the dashboard has one part: then the server knows which.
 */
export function useExplain(
  businessId: string,
  period: MetaDashboard['period'],
  currency: string | null,
) {
  const api = useEndpoints(createMetaDashboardEndpoints);
  const ai = useAiRequest();
  const [asked, setAsked] = useState<Metric | null>(null);
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<MetaMetricExplanation | null>(null);

  const ask = (metric: Metric) => {
    if (ai.pending) return;
    setAsked(metric);
    setOpen(true);
    setAnswer(null);
    void ai.run(async (key) => {
      const body = {
        metric: metric.metric,
        ...period,
        ...(currency === null ? {} : { currency }),
      };
      setAnswer(await api.explain(businessId, body, key));
    });
  };
  return {
    ask,
    asked,
    open,
    answer,
    pending: ai.pending,
    error: ai.error,
    close: () => {
      setOpen(false);
    },
  };
}

export function ExplainDialog({ explain }: { explain: ReturnType<typeof useExplain> }) {
  const { business } = useBusiness();
  const { asked, answer, pending, error, open, close } = explain;
  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={`${asked?.label ?? ''}: what is behind it`}
      footer={
        <>
          {!pending && error !== null && asked !== null && (
            <Button
              onClick={() => {
                explain.ask(asked);
              }}
            >
              Try again
            </Button>
          )}
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-body text-fg">
        {pending && (
          <p role="status" className="text-fg-muted">
            AI is reading your numbers. This can take up to 20 seconds…
          </p>
        )}
        {!pending && error !== null && (
          <p role="alert" className="text-danger-fg">
            {describeServerRefusal(error)}
          </p>
        )}
        {answer !== null && (
          <>
            <p className="break-words whitespace-pre-line">{answer.explanation}</p>
            {answer.nextSteps.length > 0 && (
              <div>
                <h3 className="font-semibold">What you could do</h3>
                <ul className="mt-1 flex list-disc flex-col gap-1 ps-5">
                  {answer.nextSteps.map((step) => (
                    <li key={step} className="break-words">
                      {step}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-caption text-fg-subtle">
              Written by AI, {formatDateTime(answer.explainedAt, business)}.{' '}
              {answer.credits === 0
                ? 'No credits used.'
                : `${formatCredits(answer.credits, business.locale)} ${answer.credits === 1 ? 'credit' : 'credits'} used.`}
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}
