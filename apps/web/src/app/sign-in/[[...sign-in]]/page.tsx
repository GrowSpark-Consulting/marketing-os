import { SignIn } from '@clerk/nextjs';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Sign in' };

export default function SignInPage() {
  return (
    <main id="main" className="grid min-h-dvh place-items-center px-4 py-10">
      <SignIn />
    </main>
  );
}
