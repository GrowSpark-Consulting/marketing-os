import { ClerkProvider } from '@clerk/nextjs';
import type { Metadata, Viewport } from 'next';
import { type ReactNode } from 'react';
import { ToastProvider } from '@/components/ui/toast';
import './globals.css';

export const metadata: Metadata = {
  title: {
    template: '%s · Marketing OS',
    default: 'Marketing OS',
  },
  // The app is private to signed-in users; customer sites (apps/sites) handle public SEO.
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: '#f5f5f5',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <ClerkProvider signInUrl="/sign-in" signUpUrl="/sign-up">
      <html lang="en">
        <body>
          <ToastProvider>{children}</ToastProvider>
        </body>
      </html>
    </ClerkProvider>
  );
}
