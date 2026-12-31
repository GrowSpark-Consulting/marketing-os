import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { PageEditor } from './page-editor';

export const metadata: Metadata = { title: 'Edit page' };

export default async function BusinessSitePageEditor({
  params,
}: PageProps<'/b/[businessId]/website/[siteId]/pages/[pageId]'>) {
  await auth.protect();
  const { siteId, pageId } = await params;
  return <PageEditor siteId={siteId} pageId={pageId} />;
}
