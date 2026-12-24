'use client';

import {
  hasPermission,
  type OnboardingState,
  type WebsiteScanResult,
} from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toConfirmBody, toFoundItemGroups } from '@/components/brain/brain-adapter';
import { FoundItemsCard } from '@/components/brain/found-items-card';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import {
  currentFollowUp,
  hasSuggestions,
  onboardingAnswerError,
  requiredMissingMessage,
  toAnswers,
  toContractSource,
  toQuestions,
} from '@/components/onboarding/onboarding-adapter';
import {
  OnboardingChat,
  type OnboardingSuggestions,
} from '@/components/onboarding/onboarding-chat';
import { OnboardingConnectStep } from '@/components/onboarding/onboarding-connect-step';
import { OnboardingSummaryCard } from '@/components/onboarding/onboarding-summary-card';
import { displaySite, WebsiteScanStatus } from '@/components/onboarding/website-scan-status';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { describeError, isTransient, UserFacingError } from '@/lib/api/errors';
import { newIdempotencyKey, useApi } from '@/lib/api/hooks';
import { isAbortError } from '@/lib/api/upload';

/** How often a running scan is read (no percentage, no estimate: D18). */
const SCAN_POLL_MS = 2_000;

type PageState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; onboarding: OnboardingState };

/**
 * Chat onboarding (D18): the server owns the questions' order, the current question and the
 * progress; every answer, skip and back returns the new state. The website scan runs beside the
 * chat and its confirm card appears under the website answer. Viewers see the chat read-only.
 */
export function OnboardingPage() {
  const { business } = useBusiness();
  const api = useApi();
  const router = useRouter();
  const canEdit = hasPermission(business.role, 'drafts.write');
  const [state, setState] = useState<PageState>({ status: 'loading' });
  const [stage, setStage] = useState<'chat' | 'connect'>('chat');

  const fetchState = useCallback(
    async (signal?: AbortSignal): Promise<PageState> => {
      try {
        const onboarding = await api.getOnboarding(business.id, signal);
        toQuestions(onboarding); // A question this build does not know: ask for a reload.
        return { status: 'ready', onboarding };
      } catch (error) {
        return { status: 'error', message: describeError(error) };
      }
    },
    [api, business.id],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchState(controller.signal).then((next) => {
      if (!controller.signal.aborted) setState(next);
    });
    return () => {
      controller.abort();
    };
  }, [fetchState]);

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    void fetchState().then(setState);
  }, [fetchState]);

  const apply = useCallback((onboarding: OnboardingState) => {
    setState({ status: 'ready', onboarding });
  }, []);

  if (state.status === 'loading') return <PageLoading label="Loading onboarding…" />;
  if (state.status === 'error') return <PageError message={state.message} onRetry={retry} />;

  if (stage === 'connect') {
    return (
      <div className="mx-auto w-full max-w-2xl">
        <OnboardingConnectStep
          onContinue={() => {
            router.push(`/b/${business.id}` as Route);
          }}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <PageHeader
        title={`Set up ${business.name}`}
        description="A few questions so Marketing OS knows your business. You can change every answer later in the Business Brain."
      />
      {state.onboarding.status === 'finished' ? <FinishedNotice businessId={business.id} /> : null}
      <Chat
        businessId={business.id}
        onboarding={state.onboarding}
        canEdit={canEdit}
        onState={apply}
        onFinished={(onboarding) => {
          apply(onboarding);
          setStage('connect');
        }}
      />
    </div>
  );
}

function FinishedNotice({ businessId }: { businessId: string }) {
  return (
    <Card>
      <CardHeader
        title="Onboarding is finished"
        description="Change your answers in the Business Brain."
        className="mb-3"
      />
      <div className="flex flex-wrap gap-2">
        <Link
          href={`/b/${businessId}` as Route}
          className="text-body font-semibold text-brand underline"
        >
          Go to the dashboard
        </Link>
        <Link
          href={`/b/${businessId}/brain` as Route}
          className="text-body font-semibold text-brand underline"
        >
          Open the Business Brain
        </Link>
      </div>
    </Card>
  );
}

type ChatProps = {
  businessId: string;
  onboarding: OnboardingState;
  canEdit: boolean;
  onState: (onboarding: OnboardingState) => void;
  onFinished: (onboarding: OnboardingState) => void;
};

function Chat({ businessId, onboarding, canEdit, onState, onFinished }: ChatProps) {
  const api = useApi();
  const questions = toQuestions(onboarding);
  const answers = toAnswers(onboarding);
  const finished = onboarding.status === 'finished';
  const current = onboarding.currentQuestionId;

  // ---- Suggestions for the current describing question ----
  const [loaded, setLoaded] = useState<{ id: string; items: readonly string[] } | null>(null);
  const suggestFor = canEdit && hasSuggestions(current) ? current : null;
  useEffect(() => {
    if (suggestFor === null) return;
    const controller = new AbortController();
    api.getOnboardingSuggestions(businessId, suggestFor, controller.signal).then(
      (result) => {
        setLoaded({ id: suggestFor, items: result.items });
      },
      (error: unknown) => {
        // Suggestions are optional: without them the user just types.
        if (!isAbortError(error)) setLoaded({ id: suggestFor, items: [] });
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, businessId, suggestFor]);
  const suggestions: OnboardingSuggestions =
    suggestFor === null
      ? { status: 'none' }
      : loaded?.id === suggestFor
        ? loaded.items.length > 0
          ? { status: 'ready', items: loaded.items }
          : { status: 'none' }
        : { status: 'loading' };

  // ---- Website scan: read while it runs, then load its card ----
  const scan = onboarding.scan;
  const [scanResult, setScanResult] = useState<WebsiteScanResult | null>(null);
  const shown = scanResult?.scan?.id === scan?.id ? scanResult : null;
  const shownScan = shown?.scan ?? scan;
  const scanId = scan?.id ?? null;
  /** Why the scan could not be read or run again; the chat carries on without it. */
  const [scanProblem, setScanProblem] = useState<string | null>(null);
  const [retryingScan, setRetryingScan] = useState(false);
  const [scanReads, setScanReads] = useState(0);
  const settled =
    shown !== null &&
    (shown.scan?.state === 'failed' || (shown.scan?.state === 'completed' && shown.found !== null));
  useEffect(() => {
    if (scanId === null || settled) return;
    const controller = new AbortController();
    const read = () => {
      api.getWebsiteScan(businessId, controller.signal).then(
        (result) => {
          setScanResult(result);
          const done =
            result.scan?.state === 'failed' ||
            (result.scan?.state === 'completed' && result.found !== null);
          if (!done && !controller.signal.aborted) timer = setTimeout(read, SCAN_POLL_MS);
        },
        (error: unknown) => {
          if (isAbortError(error) || controller.signal.aborted) return;
          // A short outage: keep reading. Anything else will not fix itself, so stop and say so.
          if (isTransient(error)) timer = setTimeout(read, SCAN_POLL_MS * 2);
          else setScanProblem(describeError(error));
        },
      );
    };
    let timer = setTimeout(read, 0);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, businessId, scanId, settled, scanReads]);

  const cardRef = useRef<HTMLDivElement>(null);
  const found = shown?.found ?? null;
  const confirmed = found !== null && found.confirmedAt !== null;

  const retryScan = useCallback(async () => {
    setScanProblem(null);
    setRetryingScan(true);
    try {
      await api.retryWebsiteScan(businessId, newIdempotencyKey());
      onState(await api.getOnboarding(businessId));
    } catch (error) {
      setScanProblem(describeError(error));
      setScanResult(null); // Read the scan again: it may have changed (or run out of retries).
    } finally {
      setRetryingScan(false);
    }
  }, [api, businessId, onState]);

  const scanSlot = shownScan && (
    <>
      <WebsiteScanStatus
        site={shownScan.url}
        state={shownScan.state}
        onRetry={
          canEdit && shownScan.canRetry && !retryingScan
            ? () => {
                void retryScan();
              }
            : undefined
        }
      />
      {scanProblem !== null && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-caption text-danger-fg">
          {scanProblem}
          {!settled && (
            <Button
              size="sm"
              variant="subtle"
              onClick={() => {
                setScanProblem(null);
                setScanReads((count) => count + 1);
              }}
            >
              Check the website again
            </Button>
          )}
        </div>
      )}
      {shownScan.state === 'completed' && found !== null && (
        <div
          ref={cardRef}
          tabIndex={-1}
          className="scroll-mt-16 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <FoundItemsCard
            key={shownScan.id}
            title={`Found on ${displaySite(shownScan.url)}`}
            groups={toFoundItemGroups(found)}
            canEdit={canEdit && !confirmed}
            onConfirm={async (choices) => {
              const { items, problem } = toConfirmBody(found, choices);
              if (problem !== null) throw new UserFacingError(problem);
              await api.confirmWebsiteScan(businessId, { items }, newIdempotencyKey());
              setScanResult(await api.getWebsiteScan(businessId));
            }}
          />
        </div>
      )}
    </>
  );

  const notice =
    shownScan && current !== null && shownScan.state === 'completed' && found && !confirmed ? (
      <ScanNotice
        text={`We finished reading ${displaySite(shownScan.url)}.`}
        actionLabel="Review what we found"
        onAction={() => {
          cardRef.current?.scrollIntoView({ block: 'start' });
          cardRef.current?.focus({ preventScroll: true });
        }}
      />
    ) : shownScan && current !== null && shownScan.state === 'failed' ? (
      <ScanNotice
        text={`We could not read ${displaySite(shownScan.url)}. Carry on with the questions.`}
      />
    ) : null;

  return (
    <OnboardingChat
      questions={questions}
      answers={answers}
      currentQuestionId={current}
      progress={onboarding.progress}
      suggestions={suggestions}
      followUp={currentFollowUp(onboarding)}
      after={scanSlot ? { website: scanSlot } : undefined}
      notice={notice}
      canEdit={canEdit && !finished}
      onAnswer={async (questionId, value, source) => {
        try {
          onState(
            await api.answerOnboarding(
              businessId,
              {
                questionId,
                value: typeof value === 'string' ? value : [...value],
                given: toContractSource(source),
              },
              newIdempotencyKey(),
            ),
          );
        } catch (error) {
          const message = onboardingAnswerError(error);
          if (message !== undefined) throw new UserFacingError(message);
          throw error;
        }
      }}
      onSkip={async (questionId) => {
        onState(await api.skipOnboardingQuestion(businessId, questionId, newIdempotencyKey()));
      }}
      onEdit={async (questionId) => {
        onState(await api.backToOnboardingQuestion(businessId, questionId, newIdempotencyKey()));
      }}
      summary={
        finished ? undefined : (
          <OnboardingSummaryCard
            questions={questions}
            answers={answers}
            canEdit={canEdit}
            onEdit={async (questionId) => {
              onState(
                await api.backToOnboardingQuestion(businessId, questionId, newIdempotencyKey()),
              );
            }}
            onFinish={async () => {
              try {
                onFinished(await api.finishOnboarding(businessId, newIdempotencyKey()));
              } catch (error) {
                const missing = requiredMissingMessage(error);
                if (missing !== undefined) {
                  // Show the questions the server says are missing, with its latest state.
                  onState(await api.getOnboarding(businessId));
                  throw new UserFacingError(missing);
                }
                throw error;
              }
            }}
          />
        )
      }
    />
  );
}

function ScanNotice({
  text,
  actionLabel,
  onAction,
}: {
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-surface-subtle px-3 py-2 text-caption text-fg-muted">
      {text}
      {actionLabel && onAction && (
        <Button size="sm" variant="subtle" onClick={onAction}>
          {actionLabel}
        </Button>
      )}
    </p>
  );
}
