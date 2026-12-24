import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { ContactsPage } from './contacts-page';

export const metadata: Metadata = { title: 'Contacts & Leads' };

export default async function BusinessContactsPage({
  searchParams,
}: PageProps<'/b/[businessId]/contacts'>) {
  await auth.protect();
  const { deleted, tag } = await searchParams;
  return (
    <ContactsPage
      deletedContactId={typeof deleted === 'string' ? deleted : undefined}
      initialTag={typeof tag === 'string' ? tag : undefined}
    />
  );
}
