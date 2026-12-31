/**
 * The fonts a site can pick (contracts `SITE_FONTS`), self-hosted by Next.js at build time, so a visitor's browser never
 * asks Google for them. Not preloaded: a page downloads only the font its site uses.
 */
import { Inter, Lato, Merriweather, Noto_Sans, Playfair_Display, Poppins } from 'next/font/google';
import type { SITE_FONTS } from '@marketing-os/contracts';

const inter = Inter({ subsets: ['latin', 'latin-ext'], display: 'swap', preload: false });
const poppins = Poppins({
  subsets: ['latin', 'latin-ext', 'devanagari'],
  weight: ['400', '600', '700'],
  display: 'swap',
  preload: false,
});
const lato = Lato({
  subsets: ['latin', 'latin-ext'],
  weight: ['400', '700'],
  display: 'swap',
  preload: false,
});
const merriweather = Merriweather({
  subsets: ['latin', 'latin-ext'],
  weight: ['400', '700'],
  display: 'swap',
  preload: false,
});
const playfairDisplay = Playfair_Display({
  subsets: ['latin', 'latin-ext'],
  display: 'swap',
  preload: false,
});
const notoSans = Noto_Sans({
  subsets: ['latin', 'latin-ext', 'devanagari'],
  display: 'swap',
  preload: false,
});

export const FONT_FAMILIES: Readonly<Record<(typeof SITE_FONTS)[number], string>> = {
  inter: inter.style.fontFamily,
  poppins: poppins.style.fontFamily,
  lato: lato.style.fontFamily,
  merriweather: merriweather.style.fontFamily,
  playfair_display: playfairDisplay.style.fontFamily,
  noto_sans: notoSans.style.fontFamily,
};
