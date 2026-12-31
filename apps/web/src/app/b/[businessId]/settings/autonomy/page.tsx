import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { AutonomyPage } from './autonomy-page';

export const metadata: Metadata = { title: 'Autonomy and limits' };

export default async function BusinessAutonomyPage() {
  await auth.protect();
  return <AutonomyPage />;
}
