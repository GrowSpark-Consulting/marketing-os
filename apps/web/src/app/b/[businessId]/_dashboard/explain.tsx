'use client';

import type { Attribution, DashboardExplanation } from '@marketing-os/contracts';
import { useState } from 'react';
import { useAiRequest } from '@/components/ads/use-ai-request';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { createDashboardEndpoints, type Days } from '@/lib/api/endpoints-dashboard';
import { describeServerRefusal } from '@/lib/api/errors';
import { useEndpoints } from '@/lib/api/hooks';
import { formatCredits, formatDateTime } from '@/lib/format';
import type { Subject } from './model';

/** Asks the AI what is behind a number: only when `ask` is called from a click, because it uses credits. */
export function useExplainNumber(businessId: string, period: Days, attribution: Attribution) {
  const api = useEndpoints(createDashboardEndpoints);
  const ai = useAiRequest();
  const [asked, setAsked] = useState<Subject | null>(null);
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<DashboardExplanation | null>(null);

  const ask = (subject: Subject) => {
    if (ai.pending) return;
    setAsked(subject);
    setOpen(true);
    setAnswer(null);
    const { metric, currency } = subject;
    const body = {
      metric,
      ...period,
      attribution,
      ...(currency === undefined ? {} : { currency }),
    };
    void ai.run(async (key) => {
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
export type ExplainNumber = ReturnType<typeof useExplainNumber>;

export function ExplainButton({ explain, subject }: { explain: ExplainNumber; subject: Subject }) {
  const { currency, label } = subject;
  return (
    <Button
      size="sm"
      variant="subtle"
      className="-ms-3"
      aria-label={`Explain ${label}${currency === undefined ? '' : ` in ${currency}`}`}
      disabled={explain.pending}
      onClick={() => {
        explain.ask(subject);
      }}
    >
      Explain
    </Button>
  );
}

export function ExplainNumberDialog({ explain }: { explain: ExplainNumber }) {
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
