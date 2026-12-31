import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { SegmentsPage } from './segments-page';

export const metadata: Metadata = { title: 'Segments' };

export default async function BusinessSegmentsPage() {
  await auth.protect();
  return <SegmentsPage />;
}
