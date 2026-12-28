import type { Route } from 'next';
import { redirect } from 'next/navigation';

/** The submitted campaigns are listed on the Campaigns page. */
export default async function BusinessSubmittedCampaignsPage({
  params,
}: PageProps<'/b/[businessId]/ads/campaigns'>) {
  const { businessId } = await params;
  redirect(`/b/${businessId}/ads` as Route);
}
