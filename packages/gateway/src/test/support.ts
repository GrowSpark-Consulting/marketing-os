/**
 * Shared test setup for packages/gateway: real PostgreSQL, a business per test, members of each role
 * (created through the tenant client), contexts per actor, a log-only email capture and in-process
 * outbox delivery.
 */
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { Role } from '@marketing-os/contracts';
import {
  createLogger,
  getContext,
  noopErrorReporter,
  runWithContext,
  type EmailMessage,
  type Logger,
} from '@marketing-os/core';
import { createDatabase, type Database } from '@marketing-os/db';
import type { JobDefinition, JobRuntime } from '@marketing-os/queue';
import { deliverOutbox } from '@marketing-os/queue/testing';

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

export const silentLogger: Logger = createLogger({
  level: 'silent',
  destination: new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  }),
});

export interface Person {
  userId: string;
  email: string;
  name: string;
  membershipId: string;
  role: Role;
}

export interface TestBusiness {
  businessId: string;
  owner: Person;
  /** Adds an active member with `role`. */
  member(role: Role, label?: string): Promise<Person>;
}

export async function createTestBusiness(database: Database, label: string): Promise<TestBusiness> {
  const run = randomUUID().slice(0, 8);
  const ownerUser = await database.identity.syncUser({
    provider: 'test',
    providerUserId: `gw-${label}-owner-${run}`,
    email: `gw-${label}-owner.${run}@example.com`,
    name: `Owner ${label}`,
  });
  const business = await database.identity.createBusinessWithOwner(ownerUser.id, {
    name: `Gateway ${label} ${run}`,
    slug: `gateway-${label}-${run}`,
  });
  const businessId = business.id;
  const ownerMembership = await asSystemTest(database, businessId, () =>
    getContext().db.membership.findFirstOrThrow({
      where: { userId: ownerUser.id },
      select: { id: true },
    }),
  );
  return {
    businessId,
    owner: {
      userId: ownerUser.id,
      email: ownerUser.email,
      name: `Owner ${label}`,
      membershipId: ownerMembership.id,
      role: 'owner',
    },
    async member(role, memberLabel = role) {
      const name = `${memberLabel} ${label}`;
      const user = await database.identity.syncUser({
        provider: 'test',
        providerUserId: `gw-${label}-${memberLabel}-${run}-${randomUUID().slice(0, 4)}`,
        email: `gw-${label}-${memberLabel}.${run}.${randomUUID().slice(0, 4)}@example.com`,
        name,
      });
      const membership = await asSystemTest(database, businessId, () =>
        getContext().db.membership.create({
          data: { businessId, userId: user.id, role },
          select: { id: true },
        }),
      );
      return { userId: user.id, email: user.email, name, membershipId: membership.id, role };
    },
  };
}

/** Runs `fn` as the signed-in `person` (a request), optionally after a recent sign-in. */
export function asPerson<T>(
  database: Database,
  businessId: string,
  person: Person,
  fn: () => Promise<T>,
  options: { recentLogin?: boolean } = {},
): Promise<T> {
  return runWithContext(
    {
      requestId: `req-${randomUUID()}`,
      actorType: 'user',
      database,
      userId: person.userId,
      businessId,
      role: person.role,
    },
    async () => {
      if (options.recentLogin === true) getContext().markRecentLogin();
      return fn();
    },
  );
}

/** Runs `fn` as the AI acting for `person` (an AI job). */
export function asAi<T>(
  database: Database,
  businessId: string,
  person: Person | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  return runWithContext(
    {
      requestId: `job-${randomUUID()}`,
      correlationId: `corr-${randomUUID().slice(0, 8)}`,
      actorType: 'ai',
      database,
      businessId,
      ...(person === undefined ? {} : { userId: person.userId }),
    },
    fn,
  );
}

export function asSystemTest<T>(database: Database, businessId: string, fn: () => Promise<T>) {
  return runWithContext(
    { requestId: `sys-${randomUUID()}`, actorType: 'system', database, businessId },
    fn,
  );
}

/** Captured emails plus an outbox delivery that runs the given jobs in-process. */
export function outbox(database: Database) {
  const emails: EmailMessage[] = [];
  const runtime: JobRuntime = { database, logger: silentLogger, errorReporter: noopErrorReporter };
  return {
    emails,
    sender: {
      send(message: EmailMessage) {
        emails.push(message);
        return Promise.resolve();
      },
    },
    deliver: (
      businessId: string,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each definition checks its own payload
      definitions: readonly JobDefinition<any>[],
      now?: () => Date,
    ) => deliverOutbox(businessId, definitions, runtime, now),
  };
}

export async function activityOf(database: Database, businessId: string) {
  return asSystemTest(database, businessId, () =>
    getContext().db.activityLog.findMany({ orderBy: { id: 'asc' } }),
  );
}
