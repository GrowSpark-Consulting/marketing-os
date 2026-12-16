/**
 * Shared test setup for packages/queue: real PostgreSQL and Redis (from .env or CI), a business per
 * test file created through the identity store, a log capture and a recording error reporter.
 */
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import {
  createLogger,
  getContext,
  runWithContext,
  type ErrorReporter,
  type Logger,
} from '@marketing-os/core';
import { createDatabase, type Database } from '@marketing-os/db';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set. Start Docker (pnpm infra:up) and create .env.`);
  }
  return value;
}

export function testDatabase(): Database {
  return createDatabase({ connectionString: requireEnv('DATABASE_URL') });
}

export interface LogCapture {
  logger: Logger;
  lines(): Record<string, unknown>[];
  text(): string;
}

export function captureLogs(): LogCapture {
  const chunks: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk.toString('utf8'));
      callback();
    },
  });
  return {
    logger: createLogger({ level: 'debug', destination }),
    text: () => chunks.join(''),
    lines: () =>
      chunks
        .join('')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

export interface RecordingReporter extends ErrorReporter {
  reports: { error: unknown; tags: Readonly<Record<string, string>> | undefined }[];
}

export function recordingReporter(): RecordingReporter {
  const reports: RecordingReporter['reports'] = [];
  return {
    enabled: true,
    reports,
    captureException(error, context) {
      reports.push({ error, tags: context.tags });
    },
    close: () => Promise.resolve(),
  };
}

/** A new user and a new business owned by them. */
export async function createTestBusiness(
  database: Database,
  label: string,
): Promise<{ businessId: string; userId: string }> {
  const run = randomUUID().slice(0, 8);
  const user = await database.identity.syncUser({
    provider: 'test',
    providerUserId: `${label}-${run}`,
    email: `${label}.${run}@example.com`,
    name: `Owner ${label}`,
  });
  const business = await database.identity.createBusinessWithOwner(user.id, {
    name: `Queue ${label} ${run}`,
    slug: `queue-${label}-${run}`,
  });
  return { businessId: business.id, userId: user.id };
}

/** Runs `fn` as the system in the business's context. */
export function asSystem<T>(database: Database, businessId: string, fn: () => Promise<T>) {
  return runWithContext(
    { requestId: `test-${randomUUID()}`, actorType: 'system', database, businessId },
    fn,
  );
}

export { getContext };
