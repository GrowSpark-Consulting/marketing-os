import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { DuplicatesPage } from './duplicates-page';

export const metadata: Metadata = { title: 'Possible duplicates' };

export default async function BusinessDuplicatesPage() {
  await auth.protect();
  return <DuplicatesPage />;
}
