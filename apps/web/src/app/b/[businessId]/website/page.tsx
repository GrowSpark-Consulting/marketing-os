import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { WebsiteHome } from './website-home';

export const metadata: Metadata = { title: 'Website' };

export default async function BusinessWebsitePage() {
  await auth.protect();
  return <WebsiteHome />;
}
