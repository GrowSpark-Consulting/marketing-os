import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { BusinessDeletionPage } from './business-deletion-page';

export const metadata: Metadata = { title: 'Business deletion' };

export default async function DeletionPage({
  params,
}: PageProps<'/businesses/[businessId]/deletion'>) {
  await auth.protect();
  const { businessId } = await params;
  return <BusinessDeletionPage businessId={businessId} />;
}
