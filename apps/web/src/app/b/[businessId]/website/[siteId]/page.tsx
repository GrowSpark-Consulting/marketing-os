import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { SitePages } from './site-pages';

export const metadata: Metadata = { title: 'Website pages' };

export default async function BusinessSitePage({
  params,
}: PageProps<'/b/[businessId]/website/[siteId]'>) {
  await auth.protect();
  const { siteId } = await params;
  return <SitePages siteId={siteId} />;
}
