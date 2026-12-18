import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { MediaPage } from './media-page';

export const metadata: Metadata = { title: 'Media Library' };

export default async function BusinessMediaPage() {
  await auth.protect();
  return <MediaPage />;
}
