import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { ContactImportPage } from './contact-import-page';

export const metadata: Metadata = { title: 'Import contacts' };

export default async function BusinessContactImportPage({
  searchParams,
}: PageProps<'/b/[businessId]/contacts/import'>) {
  await auth.protect();
  const { import: importId } = await searchParams;
  return <ContactImportPage importId={typeof importId === 'string' ? importId : undefined} />;
}
