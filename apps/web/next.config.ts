import type { NextConfig } from 'next';

/**
 * Sent with every page. The CSP here covers only framing, plugins and <base>: a script policy needs
 * a nonce in the proxy and Clerk's hosts, which must be tried on staging first
 * (docs/developer-b/security-findings.md).
 */
const SECURITY_HEADERS = [
  {
    key: 'Content-Security-Policy',
    value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
  },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Never send a path or query (Facebook's code, a deletion code) to another site.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Do not advertise the framework in response headers.
  poweredByHeader: false,
  // Links to routes that do not exist fail type-checking (shell navigation, Day 2 onwards).
  typedRoutes: true,
  headers: () => Promise.resolve([{ source: '/:path*', headers: SECURITY_HEADERS }]),
  turbopack: {
    rules: {
      // Tailwind CSS v4 through its Turbopack loader (Next.js 16.5 docs, "CSS > Tailwind CSS").
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
      },
    },
  },
};

export default nextConfig;
