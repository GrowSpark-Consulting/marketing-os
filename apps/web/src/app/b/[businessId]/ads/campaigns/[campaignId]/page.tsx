import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { CampaignStatusPage } from './campaign-status-page';

export const metadata: Metadata = { title: 'Campaign status' };

/** The notifications about a campaign lead here (`/ads/campaigns/{campaignId}`). */
export default async function BusinessCampaignStatusPage({
  params,
}: PageProps<'/b/[businessId]/ads/campaigns/[campaignId]'>) {
  await auth.protect();
  const { campaignId } = await params;
  return <CampaignStatusPage campaignId={campaignId} />;
}
