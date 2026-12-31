import type { NextConfig } from 'next';

/**
 * Customers' published sites. Every page is built per request from the host map and the published snapshot
 * (`src/lib/site-loader.ts`), so nothing is prerendered at build time and the build needs no storage access.
 *
 * The CSP here covers framing, plugins, <base> and where forms may post. A script policy needs a nonce for Next.js's
 * own inline scripts plus the Meta Pixel and GA4 hosts; it is part of the Day 28 security pass.
 */
const SECURITY_HEADERS = [
  {
    key: 'Content-Security-Policy',
    value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
  },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

/**
 * Where pages load our CSS, JavaScript and fonts from (`SITES_ASSET_ORIGIN`, set at build time), e.g.
 * `https://assets.sites.example.com`. Needed for domains in folder mode: there `/_next/…` on the client's domain is the
 * client's own server, not us. Empty: the page's own host (enough for the free address and whole-site domains).
 */
function assetOrigin(): string | undefined {
  const value = process.env.SITES_ASSET_ORIGIN?.trim();
  if (value === undefined || value === '') return undefined;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search !== '') {
    throw new Error('SITES_ASSET_ORIGIN must be an https:// origin without a path.');
  }
  return url.origin;
}

const assetPrefix = assetOrigin();

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  ...(assetPrefix === undefined ? {} : { assetPrefix }),
  headers: () =>
    Promise.resolve([
      { source: '/:path*', headers: SECURITY_HEADERS },
      // Fonts are loaded across origins when SITES_ASSET_ORIGIN is set; our build files are public anyway.
      {
        source: '/_next/static/:path*',
        headers: [{ key: 'Access-Control-Allow-Origin', value: '*' }],
      },
    ]),
};

export default nextConfig;
