import { clerkSetup } from '@clerk/testing/playwright';
import { readE2eEnv } from './support/env';

/**
 * Runs once in the main process before any worker starts, so the variables it sets
 * (CLERK_FAPI, CLERK_TESTING_TOKEN) reach every worker.
 *
 * - Malformed configuration throws here: the run fails rather than skipping.
 * - Missing Clerk variables: nothing to set up; the tests that need Clerk skip and name them.
 * - E2E_API_URL set: the API must answer `/api/v1/health`, or the run fails. A configured API that
 *   is down is an outage, not a reason to skip.
 */
export default async function globalSetup() {
  const env = readE2eEnv(process.env);

  const { publishableKey, missing } = env.clerk;
  if (publishableKey !== undefined && missing.length === 0) {
    // Variables were loaded by playwright.config.ts; clerkSetup must not read .env files itself.
    await clerkSetup({ publishableKey, dotenv: false });
  }

  if (env.apiUrl !== undefined) {
    const healthUrl = `${env.apiUrl}/api/v1/health`;
    let status: number | string;
    try {
      status = (await fetch(healthUrl, { signal: AbortSignal.timeout(15_000) })).status;
    } catch (error) {
      status = error instanceof Error ? error.message : String(error);
    }
    if (status !== 200) {
      throw new Error(
        `E2E_API_URL is set but ${healthUrl} did not answer 200 (${String(status)}). ` +
          'Unset E2E_API_URL to run only the tests that do not need the API.',
      );
    }
  }
}
