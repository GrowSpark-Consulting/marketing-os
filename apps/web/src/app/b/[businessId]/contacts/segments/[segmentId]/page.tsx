import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { SegmentPage } from '../segment-builder';

export const metadata: Metadata = { title: 'Segment' };

export default async function BusinessSegmentPage({
  params,
}: PageProps<'/b/[businessId]/contacts/segments/[segmentId]'>) {
  await auth.protect();
  const { segmentId } = await params;
  return <SegmentPage segmentId={segmentId} />;
}
