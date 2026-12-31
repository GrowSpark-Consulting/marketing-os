import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { SegmentPage } from '../segment-builder';

export const metadata: Metadata = { title: 'New segment' };

export default async function BusinessNewSegmentPage() {
  await auth.protect();
  return <SegmentPage />;
}
