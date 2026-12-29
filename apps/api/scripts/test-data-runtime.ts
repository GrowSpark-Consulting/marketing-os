/**
 * Shared set-up for `pnpm staging:seed` and `pnpm staging:cleanup`: config, guards, database, Clerk
 * directory, gateway. Prints the target (host and database name only, never credentials).
 */
import { fileURLToPath } from 'node:url';
import { createAi, createAiProvider } from '@marketing-os/ai';
import {
  ConfigError,
  createClerkDirectory,
  createLogger,
  loadConfig,
  noopErrorReporter,
} from '@marketing-os/core';
import { createDatabase, type Database } from '@marketing-os/db';
import { createApprovals, createGateway, defaultActionRegistry } from '@marketing-os/gateway';
import { createMemoryRateLimitStore } from '../src/auth/rate-limit.js';
import {
  assertTestDataTarget,
  parseTestUsers,
  TestDataRefusedError,
  type TestDataDependencies,
  type TestUserEmails,
} from '../src/staging/test-data.js';

export function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

export interface TestDataRuntime {
  deps: TestDataDependencies;
  emails: TestUserEmails;
  database: Database;
}

export function openTestDataRuntime(): TestDataRuntime {
  // Relative paths in DATABASE_URL (sslrootcert=infra/certs/…) are relative to the repository root,
  // where the API and worker run on Render.
  process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
  try {
    assertTestDataTarget(config.appEnv, process.argv);
    if (config.clerk.secretKey === undefined) {
      throw new TestDataRefusedError('CLERK_SECRET_KEY is required: test users are Clerk users.');
    }
    const emails = parseTestUsers(process.env.STAGING_TEST_USERS);
    const target = new URL(config.databaseUrl);
    out(
      `Target: APP_ENV=${config.appEnv}, database ${target.hostname}:${target.port}${target.pathname}`,
    );

    const logger = createLogger({ level: 'warn', base: { service: 'test-data' } });
    const database = createDatabase({ connectionString: config.databaseUrl });
    const ai = createAi({
      database,
      provider: createAiProvider(config.appEnv),
      logger,
      errorReporter: noopErrorReporter,
      rateLimits: createMemoryRateLimitStore(),
    });
    const actions = defaultActionRegistry(ai);
    return {
      emails,
      database,
      deps: {
        database,
        identity: database.identity,
        directory: createClerkDirectory(config.clerk.secretKey),
        gateway: createGateway({ platform: database.platform, actions }),
        approvals: createApprovals({ database, platform: database.platform, actions }),
      },
    };
  } catch (error) {
    if (error instanceof TestDataRefusedError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}
