/**
 * Reading one HTML page without AI (Week 2 plan day 9): readable text for brain_sources, the page's
 * links, and what can be read "by pattern, not guessed by AI": social links, tel: and mailto: links,
 * WhatsApp links, the Meta Pixel, Google Analytics 4, the site platform and a few brand hints.
 *
 * The page is untrusted data. Nothing here executes it; the text is only ever stored and quoted to
 * the AI as data (brain.draft).
 */
import { parse, type HTMLElement } from 'node-html-parser';

/** Readable text kept per page (characters). */
export const PAGE_TEXT_MAX_CHARS = 20_000;

export const SOCIAL_NETWORKS = ['facebook', 'instagram', 'linkedin', 'youtube', 'x'] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];

export const SITE_PLATFORMS = [
  'wordpress',
  'wix',
  'shopify',
  'squarespace',
  'webflow',
  'other',
] as const;
export type SitePlatform = (typeof SITE_PLATFORMS)[number];

export interface PageFacts {
  title: string | null;
  /** og:site_name or application-name. */
  siteName: string | null;
  description: string | null;
  text: string;
  /** Absolute http(s) links found on the page (without fragments), in page order, unique. */
  links: URL[];
  social: Partial<Record<SocialNetwork, string>>;
  /** Raw tel: values (normalised to E.164 later, with the business's country). */
  phones: string[];
  emails: string[];
  /** Numbers from wa.me / api.whatsapp.com links. */
  whatsappNumbers: string[];
  metaPixel: boolean;
  googleAnalytics4: boolean;
  whatsappButton: boolean;
  platform: SitePlatform;
  themeColor: string | null;
  logoUrl: string | null;
  fonts: string[];
}

const SOCIAL_HOSTS: readonly [SocialNetwork, RegExp][] = [
  ['facebook', /^(?:www\.|m\.|web\.)?facebook\.com$|^fb\.com$/],
  ['instagram', /^(?:www\.)?instagram\.com$/],
  ['linkedin', /^(?:[a-z]{2,3}\.|www\.)?linkedin\.com$/],
  ['youtube', /^(?:www\.|m\.)?youtube\.com$|^youtu\.be$/],
  ['x', /^(?:www\.|mobile\.)?(?:twitter|x)\.com$/],
];

/** Paths that are share buttons or generic pages, not the business's own profile. */
const NOT_A_PROFILE = /^\/(?:sharer|share|intent|home|login|signup|plugins|dialog|watch)\b|^\/?$/i;

const EMAIL = /\b[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}\b/gi;
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|svg|avif)$/i;

function attr(element: HTMLElement | null, name: string): string | null {
  const value = element?.getAttribute(name)?.trim();
  return value === undefined || value === '' ? null : value;
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function absolute(href: string, base: URL): URL | null {
  try {
    const url = new URL(href, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

function socialOf(url: URL): SocialNetwork | null {
  const host = url.hostname.toLowerCase();
  for (const [network, pattern] of SOCIAL_HOSTS) {
    if (pattern.test(host)) return NOT_A_PROFILE.test(url.pathname) ? null : network;
  }
  return null;
}

function whatsappNumber(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  let digits: string | null = null;
  if (host === 'wa.me') digits = url.pathname.slice(1);
  else if (host === 'api.whatsapp.com' || host === 'web.whatsapp.com')
    digits = url.searchParams.get('phone');
  if (digits === null) return null;
  const clean = digits.replace(/[^\d]/g, '');
  return clean.length >= 8 && clean.length <= 15 ? `+${clean}` : null;
}

function detectPlatform(html: string, generator: string | null): SitePlatform {
  const g = (generator ?? '').toLowerCase();
  if (g.includes('wordpress') || /\/wp-(?:content|includes)\//.test(html)) return 'wordpress';
  if (g.includes('wix') || /static\.(?:wixstatic|parastorage)\.com/.test(html)) return 'wix';
  if (/cdn\.shopify\.com|Shopify\.theme/.test(html)) return 'shopify';
  if (g.includes('squarespace') || /static1\.squarespace\.com/.test(html)) return 'squarespace';
  if (g.includes('webflow') || /data-wf-site=/.test(html)) return 'webflow';
  return 'other';
}

function readableText(root: HTMLElement): string {
  for (const node of root.querySelectorAll(
    'script, style, noscript, template, svg, iframe, object, embed, canvas, head',
  )) {
    node.remove();
  }
  return root.structuredText
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n')
    .slice(0, PAGE_TEXT_MAX_CHARS);
}

export function readHtml(html: string, pageUrl: URL): PageFacts {
  const root = parse(html, { comment: false, blockTextElements: { pre: true } });
  const meta = (selector: string) => attr(root.querySelector(selector), 'content');

  const baseHref = attr(root.querySelector('base[href]'), 'href');
  const base = (baseHref === null ? null : absolute(baseHref, pageUrl)) ?? pageUrl;

  const links: URL[] = [];
  const seen = new Set<string>();
  const social: PageFacts['social'] = {};
  const phones = new Set<string>();
  const emails = new Set<string>();
  const whatsappNumbers = new Set<string>();
  let whatsappButton = /whatsapp:\/\/send/i.test(html);

  for (const anchor of root.querySelectorAll('a[href]')) {
    const href = attr(anchor, 'href') ?? '';
    const lower = href.toLowerCase();
    if (lower.startsWith('tel:')) {
      const value = decode(href.slice(4)).trim();
      if (/^[+\d][\d\s().-]{5,24}$/.test(value)) phones.add(value);
      continue;
    }
    if (lower.startsWith('mailto:')) {
      const value = decode(href.slice(7).split('?')[0] ?? '').trim();
      if (/^[^\s@]{1,64}@[^\s@]+\.[a-z]{2,24}$/i.test(value)) emails.add(value.toLowerCase());
      continue;
    }
    const url = absolute(href, base);
    if (url === null) continue;
    const wa = whatsappNumber(url);
    if (wa !== null) {
      whatsappNumbers.add(wa);
      whatsappButton = true;
      continue;
    }
    const network = socialOf(url);
    if (network !== null) {
      social[network] ??= `${url.origin}${url.pathname}`.replace(/\/+$/, '');
      continue;
    }
    const key = url.href;
    if (!seen.has(key)) {
      seen.add(key);
      links.push(url);
    }
  }

  const fonts = new Set<string>();
  for (const link of root.querySelectorAll('link[href]')) {
    const href = attr(link, 'href') ?? '';
    const match = /fonts\.googleapis\.com\/css2?\?(.+)$/.exec(href);
    if (match === null) continue;
    for (const family of new URLSearchParams(match[1]).getAll('family')) {
      const name = (family.split(':')[0] ?? '').replace(/\+/g, ' ').trim();
      if (name !== '' && name.length <= 60) fonts.add(name);
    }
  }

  const logoElement =
    root.querySelector('header img[src*="logo" i]') ??
    root.querySelector('img[class*="logo" i], img[id*="logo" i], img[alt*="logo" i]');
  const logoSrc = attr(logoElement, 'src');
  const logo = logoSrc === null ? null : absolute(logoSrc, base);

  const themeColor = (meta('meta[name="theme-color"]') ?? '').toLowerCase();

  const title = root.querySelector('title')?.text.replace(/\s+/g, ' ').trim() ?? '';
  const facts: Omit<PageFacts, 'text' | 'emails'> = {
    title: title === '' ? null : title.slice(0, 300),
    siteName:
      meta('meta[property="og:site_name"]') ?? meta('meta[name="application-name"]') ?? null,
    description:
      meta('meta[name="description"]') ?? meta('meta[property="og:description"]') ?? null,
    links,
    social,
    phones: [...phones],
    whatsappNumbers: [...whatsappNumbers],
    metaPixel: /connect\.facebook\.net\/[^"']*\/fbevents\.js|fbq\(\s*['"]init['"]/.test(html),
    googleAnalytics4:
      /googletagmanager\.com\/gtag\/js\?id=G-[A-Z0-9]+|gtag\(\s*['"]config['"]\s*,\s*['"]G-[A-Z0-9]+/.test(
        html,
      ),
    whatsappButton,
    platform: detectPlatform(html, meta('meta[name="generator"]')),
    themeColor: /^#[0-9a-f]{6}$/.test(themeColor) ? themeColor : null,
    logoUrl: logo !== null && IMAGE_FILE.test(logo.pathname) ? logo.href : null,
    fonts: [...fonts].slice(0, 3),
  };
  const text = readableText(root);
  for (const match of text.matchAll(EMAIL)) emails.add(match[0].toLowerCase());
  return { ...facts, text, emails: [...emails].slice(0, 10) };
}
