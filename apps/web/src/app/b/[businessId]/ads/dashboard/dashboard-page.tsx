'use client';

import { AdsNav } from '@/components/ads/ads-nav';
import { MetaDashboardView } from '@/components/ads/meta-dashboard';
import { useBusiness } from '@/components/business/business-context';

export function DashboardPage() {
  const { business } = useBusiness();
  return (
    <>
      <AdsNav businessId={business.id} />
      <MetaDashboardView businessId={business.id} />
    </>
  );
}
