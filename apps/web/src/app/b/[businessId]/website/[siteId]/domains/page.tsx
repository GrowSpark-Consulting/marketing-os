import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { SiteDomains } from './site-domains';

export const metadata: Metadata = { title: 'Website domains' };

export default async function SiteDomainsPage({
  params,
}: PageProps<'/b/[businessId]/website/[siteId]/domains'>) {
  await auth.protect();
  const { siteId } = await params;
  return <SiteDomains siteId={siteId} />;
}
