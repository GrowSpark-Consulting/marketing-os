'use client';

import { hasPermission } from '@marketing-os/contracts';
import { AdsNav } from '@/components/ads/ads-nav';
import { CampaignWizard } from '@/components/ads/campaign-wizard';
import { useBusiness } from '@/components/business/business-context';
import type { EditableStep } from '@/lib/api/endpoints-campaigns';

export function CampaignDraftPage({
  draftId,
  initialStep,
}: {
  draftId: string;
  initialStep: EditableStep;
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
      />
    </>
  );
}
