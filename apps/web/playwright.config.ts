import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

/**
 * Week 1 staging smoke suite (Frontend Plan, day 7). Variables are listed in apps/web/.env.example
 * (section "Playwright smoke suite"); see docs/staging-handoff-dev-b.md for the test users.
 *
 * Optional local files, never committed (.env.* is git-ignored): `.env.e2e.local` first, then the
 * app's `.env.local`. Variables already set in the shell win over both.
 */
for (const file of ['.env.e2e.local', '.env.local']) {
  const envPath = path.join(import.meta.dirname, file);
  if (existsSync(envPath)) process.loadEnvFile(envPath);
}

const baseURL = process.env.PLAYWRIGHT_BASE_URL?.trim() || 'http://localhost:3000';

export default defineConfig({
  testDir: './e2e',
  // Only Playwright files; e2e/support/*.test.ts are Vitest unit tests.
  testMatch: /.*\.(spec|setup)\.ts$/,
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      // Signs each configured seat in once with the Clerk email code (e2e/.auth/<seat>.json).
      name: 'setup',
      testMatch: /auth\.setup\.ts$/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'chromium',
      testMatch: /.*\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
    },
  ],
});
