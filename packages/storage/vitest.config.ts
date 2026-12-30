import { fileURLToPath } from 'node:url';
import { defaultServerConditions, loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

// Resolve workspace packages to their TypeScript source (see the "@marketing-os/source" export condition).
// Without `module`: the AWS SDK's `module` build (dist-es) uses extensionless imports Node cannot
// load; Node itself picks the SDK's `node` (CommonJS) build.
const conditions = [
  '@marketing-os/source',
  ...defaultServerConditions.filter((condition) => condition !== 'module'),
];
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Integration tests need the STORAGE_* variables: from the shell or CI, else the root .env.
    env: loadEnv('test', repoRoot, ''),
    testTimeout: 15_000,
    // The files a test file stored are deleted when it is done.
    setupFiles: ['./src/test-cleanup/setup-file.ts'],
  },
});
