'use client';

import type { AiEstimate, AiEstimateRequest } from '@marketing-os/contracts';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { useToast } from '@/components/ui/toast';
import { aiConfirmEstimate } from '@/lib/api/errors';
import { useApi } from '@/lib/api/hooks';
import { toHeavyTaskAllowance, toHeavyTaskEstimate } from './adapters';
import { HeavyTaskNotice, type HeavyTaskChoice } from './heavy-task-notice';

/** Starts the AI work; `confirmed` is true once the user chose Continue in the heavy-task notice. */
export type StartAiTask<T> = (confirmed: boolean) => Promise<T>;

type OpenNotice = { estimate: AiEstimate; resolve: (choice: HeavyTaskChoice | null) => void };

/**
 * Runs AI work with the heavy-task notice (V1 plan 9.8; contracts shared/ai.ts):
 *
 * 1. Asks for the estimate (no side effects).
 * 2. When the server says the task needs confirmation, or is blocked, shows the notice. Blocked:
 *    Continue is disabled and only Cancel is left.
 * 3. Starts the work, with `confirmed: true` if the user chose Continue.
 * 4. If the API still answers 428 AI_CONFIRM_REQUIRED (the choice changed meanwhile), shows the
 *    notice from the estimate in the error and sends the request once more.
 *
 * "Don't remind me" is saved on the server (PUT …/ai/reminders/{task}) before the work starts; if
 * that fails the work still runs and a toast says the notice will show again.
 *
 * The browser never decides whether AI work may run: every step is the API's check.
 * `run` resolves to undefined when the user cancels. Other errors are thrown for the caller.
 */
export function useAiTask(
  businessId: string,
  { locale, canRemember }: { locale: string; canRemember: boolean },
): {
  run: <T>(request: AiEstimateRequest, start: StartAiTask<T>) => Promise<T | undefined>;
  notice: ReactNode;
} {
  const api = useApi();
  const toast = useToast();
  const [open, setOpen] = useState<OpenNotice | null>(null);
  const openRef = useRef<OpenNotice | null>(null);

  const ask = useCallback(
    (estimate: AiEstimate) =>
      new Promise<HeavyTaskChoice | null>((resolve) => {
        const next = { estimate, resolve };
        openRef.current = next;
        setOpen(next);
      }),
    [],
  );

  const close = useCallback((choice: HeavyTaskChoice | null) => {
    const current = openRef.current;
    if (current === null) return;
    openRef.current = null;
    setOpen(null);
    current.resolve(choice);
  }, []);

  const remember = useCallback(
    async (choice: HeavyTaskChoice, task: string) => {
      if (!choice.dontRemind || !canRemember) return;
      try {
        await api.muteAiReminder(businessId, task);
      } catch {
        toast.show({
          title: 'Your choice was not saved',
          description: 'You will see the credit notice for this task again next time.',
          variant: 'warning',
        });
      }
    },
    [api, businessId, canRemember, toast],
  );

  const run = useCallback(
    async <T,>(request: AiEstimateRequest, start: StartAiTask<T>): Promise<T | undefined> => {
      const estimate = await api.estimateAi(businessId, request);
      let confirmed = false;
      if (estimate.blocked || estimate.requiresConfirmation) {
        const choice = await ask(estimate);
        if (choice === null) return undefined;
        await remember(choice, estimate.task);
        confirmed = true;
      }
      try {
        return await start(confirmed);
      } catch (error) {
        const fromServer = aiConfirmEstimate(error);
        if (confirmed || fromServer === undefined) throw error;
        const choice = await ask(fromServer);
        if (choice === null) return undefined;
        await remember(choice, fromServer.task);
        return start(true);
      }
    },
    [api, ask, businessId, remember],
  );

  const notice = (
    <HeavyTaskNotice
      open={open !== null}
      taskLabel={open?.estimate.taskLabel ?? ''}
      estimate={
        open === null
          ? { status: 'loading' }
          : { status: 'success', data: toHeavyTaskEstimate(open.estimate) }
      }
      allowance={open === null ? null : toHeavyTaskAllowance(open.estimate)}
      locale={locale}
      allowDontRemind={canRemember}
      onContinue={(choice) => {
        close(choice);
      }}
      onCancel={() => {
        close(null);
      }}
    />
  );

  return { run, notice };
}
