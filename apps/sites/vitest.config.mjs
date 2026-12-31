import { fileURLToPath } from 'node:url';
import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

// Same as the other packages: resolve workspace packages to their TypeScript source (see the
// "@marketing-os/source" export condition), plus the app's "@/" path alias.
const conditions = ['@marketing-os/source', ...defaultServerConditions];

export default defineConfig({
  resolve: {
    conditions,
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  ssr: { resolve: { conditions } },
  test: {
    projects: [
      {
        // Loading, caching and the sections rendered to HTML on the server: no DOM needed.
        extends: true,
        test: { name: 'node', environment: 'node', include: ['src/**/*.test.{ts,tsx}'] },
      },
    ],
  },
});
