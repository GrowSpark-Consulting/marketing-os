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
        // Logic, API client and MSW tests: no DOM.
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['src/**/*.test.ts', 'e2e/support/**/*.test.ts'],
        },
      },
      {
        // Component interaction tests (Testing Library on jsdom).
        extends: true,
        test: {
          name: 'dom',
          environment: 'jsdom',
          include: ['src/**/*.test.tsx'],
          setupFiles: ['./src/test/setup-dom.ts'],
        },
      },
    ],
  },
});
