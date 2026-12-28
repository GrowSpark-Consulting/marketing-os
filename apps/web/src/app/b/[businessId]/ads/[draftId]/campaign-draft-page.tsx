'use client';

import { hasPermission } from '@marketing-os/contracts';
import { AdsNav } from '@/components/ads/ads-nav';
import { CampaignWizard } from '@/components/ads/campaign-wizard';
import type { OpenStep } from '@/components/ads/campaign-model';
import { useBusiness } from '@/components/business/business-context';

export function CampaignDraftPage({
  draftId,
  initialStep,
}: {
  draftId: string;
  initialStep: OpenStep;
}) {
  const { business } = useBusiness();
  return (
    <>
      <AdsNav businessId={business.id} />
      <CampaignWizard
        businessId={business.id}
        draftId={draftId}
        initialStep={initialStep}
        canEdit={hasPermission(business.role, 'drafts.write')}
        needsApproval={!hasPermission(business.role, 'approvals.decide')}
      />
    </>
  );
}
