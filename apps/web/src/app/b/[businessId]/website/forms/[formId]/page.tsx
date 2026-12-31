import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { FormBuilder } from './form-builder';

export const metadata: Metadata = { title: 'Website form' };

export default async function WebsiteFormPage({
  params,
}: PageProps<'/b/[businessId]/website/forms/[formId]'>) {
  await auth.protect();
  const { formId } = await params;
  return <FormBuilder formId={formId} />;
}
