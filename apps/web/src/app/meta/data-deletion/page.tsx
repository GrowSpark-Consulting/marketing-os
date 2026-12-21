import type { Metadata } from 'next';
import { DataDeletionPage } from './data-deletion-page';

export const metadata: Metadata = { title: 'Facebook data deletion status' };

export default async function MetaDataDeletionRoute({
  searchParams,
}: {
  searchParams: Promise<{ code?: string | string[] }>;
}) {
  const { code } = await searchParams;
  return <DataDeletionPage code={typeof code === 'string' ? code : undefined} />;
}
