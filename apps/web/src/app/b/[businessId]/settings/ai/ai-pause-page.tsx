'use client';

import { hasPermission, type AiPause } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useState } from 'react';
import { AiMessage } from '@/components/ai/ai-message';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { useToast } from '@/components/ui/toast';
import { createAiControlEndpoints } from '@/lib/api/endpoints-ai-control';
import { describeError } from '@/lib/api/errors';
import { useApiData, useEndpoints } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';

/**
 * The Owner's switch for all AI of the business (V1 plan 9.7; D41). Everyone sees whether it is on, who paused it and what goes
 * on meanwhile. Our own pause for everybody (an OpenAI problem) is a second thing: nobody here can end it, so it has its own card.
 */
export function AiPausePage() {
  const { business } = useBusiness();
  const api = useEndpoints(createAiControlEndpoints);
  const { state, reload } = useApiData(`ai-pause:${business.id}`, (signal) =>
    api.getAiPause(business.id, signal),
  );
  return (
    <>
      <PageHeader
        title="Pause AI"
        description="One switch that stops everything AI does for this business, until an Owner starts it again."
      />
      {state.status === 'loading' && <PageLoading label="Loading the AI status…" />}
      {state.status === 'error' && (
        <PageError message={describeError(state.error)} onRetry={reload} />
      )}
      {state.status === 'success' && (
        <div className="flex flex-col gap-4">
          <SwitchCard pause={state.data} onChanged={reload} />
          <KeepsRunningCard pause={state.data} />
          <PlatformCard paused={state.data.pausedByPlatform} />
          <p className="text-body text-fg-subtle">
            To let AI do more or less without stopping it, change its{' '}
            <Link
              href={`/b/${business.id}/settings/autonomy` as Route}
              className="font-semibold text-brand underline"
            >
              autonomy and limits
            </Link>
            .
          </p>
        </div>
      )}
    </>
  );
}

function SwitchCard({ pause, onChanged }: { pause: AiPause; onChanged: () => void }) {
  const { business } = useBusiness();
  const api = useEndpoints(createAiControlEndpoints);
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const { pausedByOwner } = pause;
  const paused = pausedByOwner !== null;
  const canChange = hasPermission(business.role, 'ai.pause');

  async function change(next: boolean) {
    if (pending) return;
    setPending(true);
    try {
      await api.setAiPause(business.id, next);
      toast.show({ title: next ? 'AI is paused' : 'AI is on again', variant: 'success' });
      setAsking(false);
      onChanged();
    } catch (error) {
      toast.show({
        title: next ? 'AI was not paused' : 'AI was not started',
        description: describeError(error),
        variant: 'danger',
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <CardHeader
        title="AI for this business"
        description={
          paused
            ? `Paused since ${formatDateTime(pausedByOwner.since, business)}, by ${pausedByOwner.by?.name ?? 'an Owner'}.`
            : 'AI writes drafts and suggestions, and works within the limits you set.'
        }
        actions={<Badge tone={paused ? 'warning' : 'success'}>{paused ? 'Paused' : 'On'}</Badge>}
      />
      {canChange ? (
        paused ? (
          <Button variant="primary" disabled={pending} onClick={() => void change(false)}>
            {pending ? 'Starting…' : 'Start AI again'}
          </Button>
        ) : (
          <Button
            variant="danger"
            disabled={pending}
            onClick={() => {
              setAsking(true);
            }}
          >
            Pause all AI
          </Button>
        )
      ) : (
        <p className="rounded-md bg-surface-subtle px-3 py-2 text-small text-fg-muted">
          Only an Owner can pause AI or start it again.
        </p>
      )}
      <Modal
        open={asking}
        onOpenChange={setAsking}
        title="Pause all AI?"
        description="AI stops writing, suggesting and doing anything for this business until an Owner starts it again."
        footer={
          <>
            <Button
              data-autofocus
              onClick={() => {
                setAsking(false);
              }}
            >
              Keep AI on
            </Button>
            <Button variant="danger" disabled={pending} onClick={() => void change(true)}>
              {pending ? 'Pausing…' : 'Pause all AI'}
            </Button>
          </>
        }
      >
        <GoesOn labels={pause.keepsRunning} />
      </Modal>
    </Card>
  );
}

/** The list is the server's own (a platform setting), so it is always what really goes on. */
function GoesOn({ labels }: { labels: readonly string[] }) {
  return (
    <div className="flex flex-col gap-3 text-body text-fg">
      {labels.length > 0 && (
        <div>
          <p className="font-semibold">These keep running</p>
          <ul className="mt-1 flex list-disc flex-col gap-1 ps-5">
            {labels.map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        </div>
      )}
      <p>
        Ads that are live stay live and keep spending. To stop them, pause them on the Meta Ads
        page. Your team can still do everything by hand.
      </p>
    </div>
  );
}

function KeepsRunningCard({ pause }: { pause: AiPause }) {
  return (
    <Card>
      <CardHeader
        title={pause.pausedByOwner === null ? 'If you pause AI' : 'While AI is paused'}
        description="AI writes no drafts, gives no suggestions and asks for no approvals."
      />
      <GoesOn labels={pause.keepsRunning} />
    </Card>
  );
}

function PlatformCard({ paused }: { paused: boolean }) {
  return (
    <Card>
      <CardHeader
        title="Automatic pause by Marketing OS"
        description="We stop AI for everyone when our AI provider has a problem or our limit there is used up. It is separate from your switch, and only our team can end it."
        actions={
          <Badge tone={paused ? 'warning' : 'success'}>{paused ? 'Active' : 'Not active'}</Badge>
        }
      />
      {paused && (
        <AiMessage tone="warning" title="AI is paused, our team has been notified">
          There is nothing you need to change. Starting AI with your own switch does not end this
          pause.
        </AiMessage>
      )}
    </Card>
  );
}
