import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { HomeRedirect } from './home-redirect';

export const metadata: Metadata = {
  title: 'Marketing OS',
};

/** Signed-in entry point: goes to the user's first business, or to "Create a business". */
export default async function HomePage() {
  await auth.protect();
  return <HomeRedirect />;
}
