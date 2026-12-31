import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { EmailPreferencesPage } from './email-preferences-page';

export const metadata: Metadata = { title: 'My notifications' };

export default async function BusinessNotificationSettingsPage() {
  await auth.protect();
  return <EmailPreferencesPage />;
}
