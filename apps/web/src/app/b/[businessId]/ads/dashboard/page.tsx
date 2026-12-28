import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { DashboardPage } from './dashboard-page';

export const metadata: Metadata = { title: 'Meta Ads dashboard' };

export default async function BusinessMetaDashboardPage() {
  await auth.protect();
  return <DashboardPage />;
}
