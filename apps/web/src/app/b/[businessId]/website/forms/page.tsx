import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { WebsiteForms } from './website-forms';

export const metadata: Metadata = { title: 'Website forms' };

export default async function WebsiteFormsPage() {
  await auth.protect();
  return <WebsiteForms />;
}
