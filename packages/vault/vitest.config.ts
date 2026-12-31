import { fileURLToPath } from 'node:url';
import { defaultServerConditions, loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

// Resolve workspace packages to their TypeScript source (see the "@marketing-os/source" export condition).
const conditions = ['@marketing-os/source', ...defaultServerConditions];
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Integration tests need DATABASE_URL and REDIS_URL: from the shell or CI, else the root .env.
    env: loadEnv('test', repoRoot, ''),
    testTimeout: 15_000,
    // What a test file created is deleted when it is done; a run that leaves a business behind fails.
    setupFiles: ['../db/src/test-cleanup/setup-file.ts'],
    globalSetup: ['../db/src/test-cleanup/global-setup.ts'],
  },
});
