import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { toOpenStep } from '@/components/ads/campaign-model';
import { CampaignDraftPage } from './campaign-draft-page';

export const metadata: Metadata = { title: 'Campaign' };

export default async function BusinessCampaignDraftPage({
  params,
  searchParams,
}: PageProps<'/b/[businessId]/ads/[draftId]'>) {
  await auth.protect();
  const [{ draftId }, { step }] = await Promise.all([params, searchParams]);
  return (
    <CampaignDraftPage
      draftId={draftId}
      initialStep={toOpenStep(typeof step === 'string' ? step : null)}
    />
  );
}
