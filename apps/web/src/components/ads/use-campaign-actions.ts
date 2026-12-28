'use client';

import type { Campaign } from '@marketing-os/contracts';
import { useState } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { campaignConflictReason } from '@/lib/api/errors';
import { useContentKey, useEndpoints } from '@/lib/api/hooks';
import type { useCampaign } from './use-campaign';

type Action = 'retry' | 'delete' | 'recheck' | 'pause' | 'resume' | 'budget';
/** The actions that ask first. */
type Question = Extract<Action, 'delete' | 'resume' | 'budget'>;

/** What can be done with a campaign: one at a time, and each shows the campaign the server answers with. */
export function useCampaignActions(
  businessId: string,
  campaign: Campaign,
  { show, refresh }: Pick<ReturnType<typeof useCampaign>, 'show' | 'refresh'>,
) {
  const api = useEndpoints(createCampaignsEndpoints);
  const action = usePendingAction();
  const [running, setRunning] = useState<Action | null>(null);
  const [asking, setAsking] = useState<Question | null>(null);
  const [overLimit, setOverLimit] = useState(false);
  const [paymentNotFound, setPaymentNotFound] = useState(false);
  // The same key until the campaign changes: pressing again after a lost answer does nothing twice.
  const keyFor = useContentKey();
  const { id } = campaign;

  const run = async (
    name: Action,
    send: (key: string) => Promise<Campaign>,
    content: unknown = null,
  ) => {
    const done = await action.run(async () => {
      setRunning(name);
      setOverLimit(false);
      setPaymentNotFound(false);
      try {
        const answer = await send(keyFor([name, id, campaign.updatedAt, content]));
        show(answer);
        setPaymentNotFound(name === 'recheck' && answer.status === 'needs_payment_method');
      } catch (error) {
        const reason = campaignConflictReason(error);
        setOverLimit(
          reason === 'monthly_spend_limit_exceeded' ||
            reason === 'monthly_spend_limit_not_set' ||
            (reason === 'campaign_on_hold' && campaign.hold?.kind === 'monthly_limit'),
        );
        // It may have changed meanwhile, or the answer got lost: show what it is now.
        await refresh().catch(() => undefined);
        throw error;
      } finally {
        setRunning(null);
      }
    });
    if (done && name === asking) setAsking(null);
  };

  return {
    running,
    asking,
    overLimit,
    paymentNotFound,
    error: action.error,
    retry: () => void run('retry', (key) => api.retryCampaign(businessId, id, key)),
    remove: () => void run('delete', (key) => api.deleteCreated(businessId, id, key)),
    recheck: () => void run('recheck', () => api.recheckPayment(businessId, id)),
    pause: () => void run('pause', (key) => api.pauseCampaign(businessId, id, key)),
    resume: () => void run('resume', (key) => api.resumeCampaign(businessId, id, key)),
    setBudget: (amountMinor: number) => {
      const budget = { amountMinor, currency: campaign.adAccount.currency };
      void run('budget', (key) => api.setBudget(businessId, id, { budget }, key), budget);
    },
    ask: (question: Question) => {
      action.clearError();
      setAsking(question);
    },
    keep: () => {
      if (running === null) setAsking(null);
    },
  };
}
