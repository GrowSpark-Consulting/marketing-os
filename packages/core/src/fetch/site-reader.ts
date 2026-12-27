/**
 * The website reader (Week 2 plan day 9): reads at most 10 pages of the site a user entered, on the
 * same site only, with the home page first and then the pages most likely to describe the business
 * (about, services, products, prices, offers, contact). robots.txt is respected for every page.
 * Every request goes through the safe fetcher (safe-fetch.ts).
 *
 * The result is untrusted data: readable text per page (saved to brain_sources) and the facts read
 * by pattern (html.ts). Nothing here calls the AI.
 */
import type { WEBSITE_SCAN_FAILURE_REASONS } from '@marketing-os/contracts';
import { readHtml, type PageFacts, type SitePlatform, type SocialNetwork } from './html.js';
import { ALLOW_ALL, DISALLOW_ALL, parseRobots, type RobotsRules } from './robots.js';
import { ROBOTS_USER_AGENT, SafeFetchError, type SafeFetcher } from './safe-fetch.js';

export const MAX_SITE_PAGES = 10;

export type WebsiteReadFailure = (typeof WEBSITE_SCAN_FAILURE_REASONS)[number];

export interface ReadPage {
  url: string;
  title: string | null;
  text: string;
}

export interface SiteFacts {
  siteName: string | null;
  title: string | null;
  description: string | null;
  social: Partial<Record<SocialNetwork, string>>;
  phones: string[];
  emails: string[];
  whatsappNumbers: string[];
  metaPixel: boolean;
  googleAnalytics4: boolean;
  whatsappButton: boolean;
  platform: SitePlatform;
  themeColor: string | null;
  logoUrl: string | null;
  fonts: string[];
  /** The first privacy policy link found, the home page first. */
  privacyPolicyUrl: string | null;
}

export type WebsiteReadResult =
  | { ok: true; siteUrl: string; pages: ReadPage[]; facts: SiteFacts }
  | { ok: false; reason: WebsiteReadFailure };

/** Pages worth reading first, by words in their path (V1 plan 3.8). */
const PRIORITY = [
  /about|who-we-are|our-story|company/i,
  /service|treatment|solution|what-we-do/i,
  /product|shop|menu|catalog|collection/i,
  /price|pricing|fee|package|plan|offer|deal/i,
  /contact|location|reach-us|visit/i,
  /testimonial|review|client|portfolio|gallery/i,
];
const SKIP = /\.(?:pdf|jpe?g|png|gif|webp|svg|zip|mp4|mp3|docx?|xlsx?|pptx?|css|js|xml|json|ico)$/i;
const SKIP_PATH =
  /\/(?:wp-admin|wp-login|cart|checkout|account|login|signin|signup|feed|tag|author)\b/i;

function siteKey(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

function failureOf(error: unknown): WebsiteReadFailure {
  if (!(error instanceof SafeFetchError)) return 'scan_failed';
  switch (error.reason) {
    case 'address_refused':
    case 'invalid_url':
      return 'address_refused';
    case 'timeout':
      return 'timeout';
    case 'too_large':
      return 'too_large';
    case 'unreachable':
    case 'http_error':
    case 'too_many_redirects':
      return 'unreachable';
  }
}

function isHtml(contentType: string): boolean {
  return contentType === '' || /text\/html|application\/xhtml\+xml/.test(contentType);
}

/** Decodes the body with the declared charset (UTF-8 by default). */
function decodeBody(body: Buffer, contentType: string): string {
  const charset = /charset=([^;]+)/i.exec(contentType)?.[1]?.trim().toLowerCase() ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

export interface ReadWebsiteOptions {
  fetcher: SafeFetcher;
  maxPages?: number;
}

export async function readWebsite(
  startUrl: string,
  options: ReadWebsiteOptions,
): Promise<WebsiteReadResult> {
  const { fetcher } = options;
  const maxPages = Math.min(options.maxPages ?? MAX_SITE_PAGES, MAX_SITE_PAGES);
  const robotsByOrigin = new Map<string, RobotsRules>();

  async function robotsFor(url: URL): Promise<RobotsRules> {
    const cached = robotsByOrigin.get(url.origin);
    if (cached !== undefined) return cached;
    let rules: RobotsRules;
    try {
      const page = await fetcher.fetch(new URL('/robots.txt', url.origin), {
        accept: 'text/plain',
      });
      rules = parseRobots(decodeBody(page.body, page.contentType), ROBOTS_USER_AGENT);
    } catch (error) {
      // RFC 9309 2.3.1: 4xx = no rules; unreachable (5xx, network) = disallow everything for now.
      // A refused address stays refused (the page fetch reports it).
      rules =
        error instanceof SafeFetchError &&
        error.reason === 'http_error' &&
        (error.status ?? 500) < 500
          ? ALLOW_ALL
          : error instanceof SafeFetchError && error.reason === 'address_refused'
            ? ALLOW_ALL
            : DISALLOW_ALL;
    }
    robotsByOrigin.set(url.origin, rules);
    return rules;
  }

  const allowedByRobots = async (url: URL) =>
    (await robotsFor(url)).isAllowed(`${url.pathname}${url.search}`);

  let start: URL;
  try {
    start = new URL(startUrl);
  } catch {
    return { ok: false, reason: 'address_refused' };
  }

  // Home page.
  let home: { url: URL; facts: PageFacts };
  try {
    if (!(await allowedByRobots(start))) return { ok: false, reason: 'blocked_by_robots' };
    const page = await fetcher.fetch(start);
    if (page.url.origin !== start.origin && !(await allowedByRobots(page.url))) {
      return { ok: false, reason: 'blocked_by_robots' };
    }
    if (!isHtml(page.contentType)) return { ok: false, reason: 'no_content' };
    home = { url: page.url, facts: readHtml(decodeBody(page.body, page.contentType), page.url) };
  } catch (error) {
    return { ok: false, reason: failureOf(error) };
  }

  const site = siteKey(home.url.hostname);
  const pages: { url: URL; facts: PageFacts }[] = [home];
  const visited = new Set([`${home.url.origin}${home.url.pathname}`]);

  const candidates = home.facts.links
    .filter((url) => siteKey(url.hostname) === site)
    .filter((url) => !SKIP.test(url.pathname) && !SKIP_PATH.test(url.pathname))
    .filter((url) => {
      const key = `${url.origin}${url.pathname}`;
      if (visited.has(key)) return false;
      visited.add(key);
      return true;
    })
    .map((url, index) => {
      const rank = PRIORITY.findIndex((pattern) => pattern.test(url.pathname));
      return { url, rank: rank === -1 ? PRIORITY.length : rank, index };
    })
    .sort((a, b) => a.rank - b.rank || a.index - b.index);

  for (const { url } of candidates) {
    if (pages.length >= maxPages) break;
    try {
      if (!(await allowedByRobots(url))) continue;
      const page = await fetcher.fetch(url);
      if (siteKey(page.url.hostname) !== site || !isHtml(page.contentType)) continue;
      pages.push({
        url: page.url,
        facts: readHtml(decodeBody(page.body, page.contentType), page.url),
      });
    } catch {
      // A sub-page that fails is skipped; the home page already worked.
    }
  }

  if (pages.every((page) => page.facts.text.trim().length < 20)) {
    return { ok: false, reason: 'no_content' };
  }

  const unique = (values: string[]) => [...new Set(values)];
  const social: SiteFacts['social'] = {};
  for (const page of pages) {
    for (const [network, link] of Object.entries(page.facts.social) as [SocialNetwork, string][]) {
      social[network] ??= link;
    }
  }
  return {
    ok: true,
    siteUrl: home.url.href,
    pages: pages.map((page) => ({
      url: page.url.href,
      title: page.facts.title,
      text: page.facts.text,
    })),
    facts: {
      siteName: home.facts.siteName,
      title: home.facts.title,
      description: home.facts.description,
      social,
      phones: unique(pages.flatMap((page) => page.facts.phones)).slice(0, 10),
      emails: unique(pages.flatMap((page) => page.facts.emails)).slice(0, 10),
      whatsappNumbers: unique(pages.flatMap((page) => page.facts.whatsappNumbers)).slice(0, 5),
      metaPixel: pages.some((page) => page.facts.metaPixel),
      googleAnalytics4: pages.some((page) => page.facts.googleAnalytics4),
      whatsappButton: pages.some((page) => page.facts.whatsappButton),
      platform: home.facts.platform,
      themeColor: home.facts.themeColor,
      logoUrl: home.facts.logoUrl,
      fonts: home.facts.fonts,
      privacyPolicyUrl:
        pages.map((page) => page.facts.privacyPolicyUrl).find((link) => link !== null) ?? null,
    },
  };
}
