import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { ContactFieldsPage } from './contact-fields-page';

export const metadata: Metadata = { title: 'Tags and custom fields' };

export default async function BusinessContactFieldsPage() {
  await auth.protect();
  return <ContactFieldsPage />;
}
