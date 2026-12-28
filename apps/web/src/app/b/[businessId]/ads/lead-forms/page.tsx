import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { LeadFormsPage } from './lead-forms-page';

export const metadata: Metadata = { title: 'Lead forms' };

export default async function BusinessLeadFormsPage() {
  await auth.protect();
  return <LeadFormsPage />;
}
