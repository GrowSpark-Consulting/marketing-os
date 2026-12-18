import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { BrainPage } from './brain-page';

export const metadata: Metadata = { title: 'Business Brain' };

export default async function BusinessBrainPage() {
  await auth.protect();
  return <BrainPage />;
}
