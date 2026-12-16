import { SignUp } from '@clerk/nextjs';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Create your account' };

export default function SignUpPage() {
  return (
    <main id="main" className="grid min-h-dvh place-items-center px-4 py-10">
      <SignUp />
    </main>
  );
}
