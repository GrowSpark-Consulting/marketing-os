import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { CampaignsPage } from './campaigns-page';

export const metadata: Metadata = { title: 'Campaigns' };

export default async function BusinessCampaignsPage() {
  await auth.protect();
  return <CampaignsPage />;
}
