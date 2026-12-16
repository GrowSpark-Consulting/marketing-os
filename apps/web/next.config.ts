import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Do not advertise the framework in response headers.
  poweredByHeader: false,
  // Links to routes that do not exist fail type-checking (shell navigation, Day 2 onwards).
  typedRoutes: true,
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
