/**
 * Week 10: a database error never carries a customer into the logs or Sentry. PostgreSQL quotes the whole row it refuses,
 * and Prisma the arguments of a wrong query. Here because packages/db has no logger.
 */
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { createLogger, initSentry } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const database = createDatabase({ connectionString: process.env.DATABASE_URL ?? '' });
const run = randomUUID().slice(0, 8);
// Put together here, so that the source lines Sentry shows around an error never hold them.
const NAME = ['Quoted', 'Customer', run].join(' ');
const PHONE = ['+91', '98400', '12345'].join('');
let businessId = '';

beforeAll(async () => {
  const user = await database.identity.syncUser({
    provider: 'test',
    providerUserId: `quoted-${run}`,
    email: `quoted-${run}@example.com`,
    name: 'Owner',
  });
  const business = await database.identity.createBusinessWithOwner(user.id, {
    name: 'Quoted',
    slug: `quoted-${run}`,
  });
  businessId = business.id;
});
afterAll(() => database.close());

const person = () => ({
  businessId,
  name: NAME,
  phone: PHONE,
  source: 'manual' as const,
  createdByType: 'user' as const,
});
const contacts = () => database.forBusiness(businessId).contact;

describe('a database error', () => {
  it.each([
    [
      'of a row that breaks a rule',
      () => contacts().create({ data: { ...person(), customerValueMinor: -5n } }),
    ],
    [
      'of a wrong query',
      () => contacts().create({ data: { ...person(), source: 'nonsense' as 'manual' } }),
    ],
    [
      'of a value that is too long',
      () => contacts().create({ data: { ...person(), name: NAME.repeat(50) } }),
    ],
  ])('%s says what is wrong and not about whom', async (_what, query) => {
    const error: unknown = await query().then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(Error);

    let log = '';
    const destination = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        log += chunk.toString('utf8');
        callback();
      },
    });
    createLogger({ level: 'trace', destination }).error({ err: error }, 'job failed');
    const sent: string[] = [];
    const reporter = initSentry({
      dsn: 'https://public@o0.ingest.sentry.io/0',
      environment: 'local',
      transport: () => ({
        send: (envelope) => {
          sent.push(JSON.stringify(envelope));
          return Promise.resolve({ statusCode: 200 });
        },
        flush: () => Promise.resolve(true),
      }),
    });
    reporter.captureException(error, {});
    await reporter.close(1000);

    expect(sent.length).toBeGreaterThan(0);
    for (const text of [log, sent.join('')]) {
      expect(text).toMatch(/Prisma/);
      expect(text).not.toContain(NAME);
      expect(text).not.toContain(PHONE);
    }
  });
});
