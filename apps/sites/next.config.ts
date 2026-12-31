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

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  headers: () => Promise.resolve([{ source: '/:path*', headers: SECURITY_HEADERS }]),
};

export default nextConfig;
