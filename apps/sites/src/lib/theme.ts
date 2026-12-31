/** The site's colours as CSS custom properties on `<body>`. Colours are `#rrggbb` (snapshot schema), never free CSS. */
import type { SiteSnapshot } from '@marketing-os/contracts';

/** Black or white, whichever reads better on `hex` (WCAG relative luminance). */
export function readableOn(hex: string): '#111111' | '#ffffff' {
  const channel = (start: number) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.179 ? '#111111' : '#ffffff';
}

export function themeStyle(snapshot: SiteSnapshot, fontFamily: string): Record<string, string> {
  const { primaryColor, accentColor } = snapshot.site.theme;
  return {
    '--s-primary': primaryColor,
    '--s-on-primary': readableOn(primaryColor),
    '--s-accent': accentColor,
    '--s-on-accent': readableOn(accentColor),
    '--s-font': fontFamily,
  };
}
