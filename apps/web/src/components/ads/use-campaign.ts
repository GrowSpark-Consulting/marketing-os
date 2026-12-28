'use client';

import type { Campaign } from '@marketing-os/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { isTransient } from '@/lib/api/errors';
import { useApiData, useEndpoints } from '@/lib/api/hooks';

/** The contract asks for 3 to 5 seconds. */
export const CAMPAIGN_POLL_MS = 4_000;

/**
 * One submitted campaign, read again every few seconds while the server says work is going on
 * (`inProgress`). The next read starts only after the last one was answered, and an answer that is
 * older than what is on screen is dropped. An error that will not go away by itself ends the reading.
 */
export function useCampaign(businessId: string, campaignId: string) {
  const api = useEndpoints(createCampaignsEndpoints);
  const loaded = useApiData(`campaign:${businessId}:${campaignId}`, (signal) =>
    api.getCampaign(businessId, campaignId, signal),
  );
  /** The newest answer after the first load. */
  const [latest, setLatest] = useState<Campaign | null>(null);
  const [pollError, setPollError] = useState<unknown>(null);
  /** Counts reads that failed for the moment, so another one is planned. */
  const [missed, setMissed] = useState(0);
  /** Counts answers shown: a read that started before the newest one is too old. */
  const shown = useRef(0);

  const campaign = latest ?? (loaded.state.status === 'success' ? loaded.state.data : null);

  /** Shows an answer of the server, from an action or a read. */
  const show = useCallback((answer: Campaign) => {
    shown.current += 1;
    setPollError(null);
    setMissed(0);
    setLatest(answer);
  }, []);

  const refresh = useCallback(async () => {
    const before = shown.current;
    const answer = await api.getCampaign(businessId, campaignId);
    if (shown.current === before) show(answer);
  }, [api, businessId, campaignId, show]);

  useEffect(() => {
    if (campaign?.inProgress !== true || pollError !== null) return;
    const controller = new AbortController();
    const before = shown.current;
    const timer = window.setTimeout(() => {
      api.getCampaign(businessId, campaignId, controller.signal).then(
        (answer) => {
          if (!controller.signal.aborted && shown.current === before) show(answer);
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          if (isTransient(error)) setMissed((count) => count + 1);
          else setPollError(error);
        },
      );
    }, CAMPAIGN_POLL_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [api, businessId, campaignId, campaign, missed, pollError, show]);

  return {
    state: loaded.state,
    reload: loaded.reload,
    campaign,
    /** Why reading stopped while work goes on; `refresh` starts it again. */
    pollError,
    /** The last read did not work; the next one is planned. */
    reconnecting: missed > 0,
    refresh,
    show,
  };
}
