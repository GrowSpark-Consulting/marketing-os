'use client';

import { hasPermission } from '@marketing-os/contracts';
import { AdsNav } from '@/components/ads/ads-nav';
import { CampaignStatus } from '@/components/ads/campaign-status';
import { useBusiness } from '@/components/business/business-context';

export function CampaignStatusPage({ campaignId }: { campaignId: string }) {
  const { business } = useBusiness();
  return (
    <>
      <AdsNav businessId={business.id} />
      <CampaignStatus
        key={campaignId}
        businessId={business.id}
        campaignId={campaignId}
        canEdit={hasPermission(business.role, 'drafts.write')}
      />
    </>
  );
}
