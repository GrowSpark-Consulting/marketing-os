import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { MetaCallbackPage } from './callback-page';

export const metadata: Metadata = {
  title: 'Connect with Facebook',
  referrer: 'no-referrer',
};

export default async function ConnectionsMetaCallbackPage() {
  await auth.protect();
  return <MetaCallbackPage />;
}
