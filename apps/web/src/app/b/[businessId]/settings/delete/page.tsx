import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { DeleteBusinessPage } from './delete-business-page';

export const metadata: Metadata = { title: 'Delete this business' };

export default async function BusinessDeletePage() {
  await auth.protect();
  return <DeleteBusinessPage />;
}
