import { auth } from '@clerk/nextjs/server';
import { leadStatusSchema } from '@marketing-os/contracts';
import type { Metadata } from 'next';
import { ContactsPage } from './contacts-page';

export const metadata: Metadata = { title: 'Contacts & Leads' };

export default async function BusinessContactsPage({
  searchParams,
}: PageProps<'/b/[businessId]/contacts'>) {
  await auth.protect();
  const { deleted, tag, leadStatus } = await searchParams;
  // `?leadStatus=new` or `customer`: from the main dashboard's next steps (Week 8). Else ignored.
  const status = leadStatusSchema.safeParse(leadStatus);
  return (
    <ContactsPage
      deletedContactId={typeof deleted === 'string' ? deleted : undefined}
      initialTag={typeof tag === 'string' ? tag : undefined}
      initialLeadStatus={status.success ? status.data : undefined}
    />
  );
}
