'use client';

import type { CampaignDraft } from '@marketing-os/contracts';
import { useBusiness } from '@/components/business/business-context';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { useApiData, useEndpoints } from '@/lib/api/hooks';

/** How many people the saved audience could reach. Never blocks anything, so a failure stays quiet. */
export function AudienceEstimate({ draft, changed }: { draft: CampaignDraft; changed: boolean }) {
  const { business } = useBusiness();
  const api = useEndpoints(createCampaignsEndpoints);
  const { campaign, adSet } = draft.steps;
  // Asked again after every save that can change it; step 1's ad category limits the audience.
  const { state } = useApiData(
    adSet.savedAt === null
      ? null
      : `estimate:${draft.id}:${adSet.savedAt}:${campaign.savedAt ?? ''}`,
    (signal) => api.getAudienceEstimate(business.id, draft.id, signal),
  );
  const estimate = state.status === 'success' ? state.data : null;
  const number = (value: number) =>
    new Intl.NumberFormat(business.locale, {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(value);
  const text =
    changed || adSet.savedAt === null
      ? 'Save this step to see how many people you could reach.'
      : state.status === 'loading'
        ? 'Asking Facebook…'
        : estimate?.status === 'ready' &&
            estimate.lowerBound !== null &&
            estimate.upperBound !== null
          ? `About ${number(estimate.lowerBound)} to ${number(estimate.upperBound)} people`
          : 'No estimate yet';
  return (
    <p role="status" className="rounded-md bg-surface-subtle p-3 text-body text-fg-muted">
      <span className="block font-semibold text-fg">People you could reach</span>
      {text}
    </p>
  );
}
