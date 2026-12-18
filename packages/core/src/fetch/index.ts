/**
 * `@marketing-os/core/fetch`: the safe website reader (Week 2 plan day 9). Only this code fetches
 * URLs that users type. See safe-fetch.ts for the rules.
 */
export { isPublicAddress } from './address-policy.js';
export {
  PAGE_TEXT_MAX_CHARS,
  readHtml,
  SITE_PLATFORMS,
  SOCIAL_NETWORKS,
  type PageFacts,
  type SitePlatform,
  type SocialNetwork,
} from './html.js';
export { ALLOW_ALL, DISALLOW_ALL, parseRobots, type RobotsRules } from './robots.js';
export {
  createSafeFetcher,
  ROBOTS_USER_AGENT,
  SAFE_FETCH_LIMITS,
  SafeFetchError,
  systemResolver,
  USER_AGENT,
  type FetchedPage,
  type Resolver,
  type SafeFetcher,
  type SafeFetchFailure,
  type SafeFetchOptions,
} from './safe-fetch.js';
export {
  MAX_SITE_PAGES,
  readWebsite,
  type ReadPage,
  type ReadWebsiteOptions,
  type SiteFacts,
  type WebsiteReadFailure,
  type WebsiteReadResult,
} from './site-reader.js';
