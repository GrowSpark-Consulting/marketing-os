import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { CreateBusinessForm } from './create-business-form';

export const metadata: Metadata = { title: 'Create a business' };

export default async function CreateBusinessPage() {
  await auth.protect();
  return <CreateBusinessForm />;
}
