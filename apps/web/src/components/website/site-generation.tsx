'use client';

/**
 * Write the website with AI (Week 4 plan day 24): the request, the heavy-task notice from the server's estimate, and the
 * progress of the generation until it is done or failed. The browser never decides whether it may run: the API answers
 * 428 AI_CONFIRM_REQUIRED with the estimate until the user chose Continue.
 */
import { SITE_GENERATION_STATES, type SiteGeneration } from '@marketing-os/contracts';
import { useEffect, useRef, useState } from 'react';
import { toHeavyTaskAllowance, toHeavyTaskEstimate } from '@/components/ai/adapters';
import { HeavyTaskNotice } from '@/components/ai/heavy-task-notice';
import { Button, Checkbox, Modal, TextAreaField, useToast } from '@/components/ui';
import type { WebsiteEndpoints } from '@/lib/api/endpoints-website';
import { aiConfirmEstimate } from '@/lib/api/errors';
import { newIdempotencyKey } from '@/lib/api/hooks';
import { websiteErrorText } from './website-errors';

/** How often a running generation is read again (contract: every 3 seconds). */
export const GENERATION_POLL_MS = 3_000;

const RUNNING: readonly SiteGeneration['state'][] = SITE_GENERATION_STATES.filter(
  (state) => state !== 'done' && state !== 'failed',
);
export const isRunning = (generation: SiteGeneration | null) =>
  generation !== null && RUNNING.includes(generation.state);

type Props = {
  businessId: string;
  siteId: string;
  draftVersion: number;
  locale: string;
  canEdit: boolean;
  api: Pick<WebsiteEndpoints, 'generateSite' | 'getGeneration'>;
  /** The pages changed: load them again. */
  onGenerated: () => Promise<void>;
};

type Notice = { estimate: Parameters<typeof toHeavyTaskEstimate>[0] };

/** A sentence about where the generation is. */
export function generationText(generation: SiteGeneration): string {
  switch (generation.state) {
    case 'queued':
    case 'planning':
      return 'AI is planning your pages.';
    case 'writing':
      return `AI is writing page ${String(Math.min(generation.pagesWritten + 1, generation.pagesPlanned))} of ${String(generation.pagesPlanned)}.`;
    case 'done':
      return generation.sectionsLeftEmpty === 0
        ? `AI wrote ${String(generation.pagesWritten)} pages. Check them before you publish.`
        : `AI wrote ${String(generation.pagesWritten)} pages and left ${String(generation.sectionsLeftEmpty)} sections out. Check them before you publish.`;
    case 'failed':
      return generation.failureReason ?? 'AI could not write the website this time.';
  }
}

export function SiteGenerationPanel({
  businessId,
  siteId,
  draftVersion,
  locale,
  canEdit,
  api,
  onGenerated,
}: Props) {
  const toast = useToast();
  const [generation, setGeneration] = useState<SiteGeneration | null>(null);
  const [asking, setAsking] = useState(false);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const watched = useRef<string | null>(null);

  // The latest generation when the screen opens (404: none yet).
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const latest = await api.getGeneration(businessId, siteId, controller.signal);
        setGeneration(latest);
        if (isRunning(latest)) watched.current = latest.id;
      } catch {
        // No generation yet, or it could not be read: the button still works.
      }
    })();
    return () => {
      controller.abort();
    };
  }, [api, businessId, siteId]);

  // Read a running generation again until it is done or failed.
  useEffect(() => {
    if (!isRunning(generation)) return;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const next = await api.getGeneration(businessId, siteId);
          setGeneration(next);
          if (!isRunning(next) && watched.current === next.id) {
            watched.current = null;
            await onGenerated();
            toast.show({
              title:
                next.state === 'done' ? 'Your pages are written' : 'AI could not write the website',
              description: generationText(next),
              variant: next.state === 'done' ? 'success' : 'danger',
            });
          }
        } catch {
          // Try again at the next tick.
          setGeneration((current) => (current === null ? null : { ...current }));
        }
      })();
    }, GENERATION_POLL_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [api, businessId, siteId, generation, onGenerated, toast]);

  async function start(confirmed: boolean) {
    setBusy(true);
    try {
      const started = await api.generateSite(
        businessId,
        siteId,
        {
          draftVersion,
          replaceExisting,
          ...(confirmed ? { confirmed: true } : {}),
          ...(instruction.trim() === '' ? {} : { instruction: instruction.trim() }),
        },
        newIdempotencyKey(),
      );
      setGeneration(started);
      setAsking(false);
      setNotice(null);
      if (isRunning(started)) watched.current = started.id;
      else await onGenerated();
    } catch (error) {
      const estimate = aiConfirmEstimate(error);
      if (estimate !== undefined && !confirmed) {
        setNotice({ estimate });
      } else {
        setNotice(null);
        toast.show({
          title: 'AI did not start',
          description: websiteErrorText(error),
          variant: 'danger',
        });
      }
    } finally {
      setBusy(false);
    }
  }

  const running = isRunning(generation);

  return (
    <>
      {generation !== null && (running || generation.state === 'failed') ? (
        <p role="status" className="text-body text-fg-subtle">
          {generationText(generation)}
        </p>
      ) : null}
      {canEdit ? (
        <Button
          disabled={busy || running}
          onClick={() => {
            setReplaceExisting(false);
            setInstruction('');
            setAsking(true);
          }}
        >
          Write with AI
        </Button>
      ) : null}

      <Modal
        open={asking && notice === null}
        onOpenChange={(open) => {
          if (!open) setAsking(false);
        }}
        title="Write your website with AI"
        description="AI writes Home, About, Services, Contact and a page for each main service from your Business Brain. Nothing is published."
        footer={
          <>
            <Button
              onClick={() => {
                setAsking(false);
              }}
            >
              Cancel
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => void start(false)}>
              Write pages
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <TextAreaField
            label="Anything AI should keep in mind (optional)"
            value={instruction}
            maxLength={500}
            onChange={(e) => {
              setInstruction(e.target.value);
            }}
          />
          <Checkbox
            label="Replace pages that already have sections"
            checked={replaceExisting}
            onChange={(checked) => {
              setReplaceExisting(checked);
            }}
          />
        </div>
      </Modal>

      <HeavyTaskNotice
        open={notice !== null}
        taskLabel={notice?.estimate.taskLabel ?? 'Website builder'}
        estimate={
          notice === null
            ? { status: 'loading' }
            : { status: 'success', data: toHeavyTaskEstimate(notice.estimate) }
        }
        allowance={notice === null ? null : toHeavyTaskAllowance(notice.estimate)}
        locale={locale}
        allowDontRemind={false}
        onContinue={() => void start(true)}
        onCancel={() => {
          setNotice(null);
        }}
      />
    </>
  );
}
