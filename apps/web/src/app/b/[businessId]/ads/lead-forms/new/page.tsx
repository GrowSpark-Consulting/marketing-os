import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { NewLeadFormPage } from './new-lead-form-page';

export const metadata: Metadata = { title: 'New lead form' };

export default async function BusinessNewLeadFormPage() {
  await auth.protect();
  return <NewLeadFormPage />;
}
