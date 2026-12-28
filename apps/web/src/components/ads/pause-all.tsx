'use client';

import { useState } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { useContentKey, useEndpoints } from '@/lib/api/hooks';

/** The brake: every campaign of the business, in every ad account. For Owners and Admins. */
export function PauseAll({ businessId, onDone }: { businessId: string; onDone: () => void }) {
  const api = useEndpoints(createCampaignsEndpoints);
  const pausing = usePendingAction();
  const keyFor = useContentKey();
  const [asking, setAsking] = useState(false);
  /** Counts answers, so that the next press is a new request and a lost one is not. */
  const [answers, setAnswers] = useState(0);
  const [count, setCount] = useState<number | null>(null);

  const pauseAll = async () => {
    const done = await pausing.run(async () => {
      const { campaignIds } = await api.pauseAll(businessId, keyFor(answers));
      setAnswers((n) => n + 1);
      setCount(campaignIds.length);
    });
    // Also after an error: some may be on their way.
    onDone();
    if (done) setAsking(false);
  };

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <Button
        variant="danger"
        onClick={() => {
          pausing.clearError();
          setCount(null);
          setAsking(true);
        }}
      >
        Pause all campaigns
      </Button>
      <p role="status" className="text-caption text-fg-muted">
        {count === null
          ? null
          : count === 0
            ? 'Nothing was running.'
            : `${count === 1 ? '1 campaign is' : `${String(count)} campaigns are`} being paused. The list shows how it goes.`}
      </p>
      <Modal
        open={asking}
        onOpenChange={(open) => {
          if (!open && !pausing.pending) setAsking(false);
        }}
        size="sm"
        title="Pause every running campaign on Facebook?"
        description="Campaigns that are being published stop too, and those with a start date do not start. An Owner or Admin has to resume each one by itself."
        footer={
          <>
            <Button
              disabled={pausing.pending}
              onClick={() => {
                setAsking(false);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={pausing.pending}
              aria-busy={pausing.pending || undefined}
              onClick={() => void pauseAll()}
            >
              {pausing.pending ? 'Pausing…' : 'Pause all'}
            </Button>
          </>
        }
      >
        {pausing.error !== null && (
          <p role="alert" className="text-body text-danger-fg">
            {pausing.error} Look at the list before you rely on it: campaigns may still be running.
          </p>
        )}
      </Modal>
    </div>
  );
}
