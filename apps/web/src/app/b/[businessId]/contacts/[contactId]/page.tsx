import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { ContactPage } from './contact-page';

export const metadata: Metadata = { title: 'Contact' };

export default async function BusinessContactPage({
  params,
}: PageProps<'/b/[businessId]/contacts/[contactId]'>) {
  await auth.protect();
  const { contactId } = await params;
  return <ContactPage contactId={contactId} />;
}
