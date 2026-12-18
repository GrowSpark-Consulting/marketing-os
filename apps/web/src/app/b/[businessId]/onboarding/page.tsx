import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { OnboardingPage } from './onboarding-page';

export const metadata: Metadata = { title: 'Set up your business' };

export default async function BusinessOnboardingPage() {
  await auth.protect();
  return <OnboardingPage />;
}
