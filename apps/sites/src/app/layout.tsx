import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Tracking } from '../components/tracking';
import { FONT_FAMILIES } from '../lib/fonts';
import { currentSite } from '../lib/site';
import { themeStyle } from '../lib/theme';
import './globals.css';

export const metadata: Metadata = {
  // Each page sets its own; this is the fallback for "site not found".
  title: 'Website',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const site = await currentSite();
  if (site.kind !== 'site') {
    return (
      <html lang="en">
        <body>{children}</body>
      </html>
    );
  }
  const { snapshot } = site;
  return (
    <html lang={snapshot.site.language}>
      <body style={themeStyle(snapshot, FONT_FAMILIES[snapshot.site.theme.font])}>
        {children}
        <Tracking
          metaPixelId={snapshot.site.tracking.metaPixelId}
          ga4Id={snapshot.site.tracking.ga4Id}
        />
      </body>
    </html>
  );
}
