import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { isValidJobId, jobPayloadBaseSchema, jobType } from './job-type.js';
import { DEFAULT_JOB_OPTIONS, jobIdFor } from './queues.js';

const base = { businessId: randomUUID(), correlationId: 'req-12345678' };

describe('job types', () => {
  it('need a lower-case dotted name', () => {
    expect(() =>
      jobType({
        name: 'Bad Name',
        queue: 'default',
        actor: 'system',
        schema: jobPayloadBaseSchema,
      }),
    ).toThrow(/dotted/);
    expect(() =>
      jobType({ name: 'single', queue: 'default', actor: 'system', schema: jobPayloadBaseSchema }),
    ).toThrow(/dotted/);
    expect(
      jobType({
        name: 'email.invitation',
        queue: 'default',
        actor: 'system',
        schema: jobPayloadBaseSchema,
      }).name,
    ).toBe('email.invitation');
  });

  it('every payload needs a business ID and a correlation ID, and nothing unknown', () => {
    expect(jobPayloadBaseSchema.safeParse(base).success).toBe(true);
    expect(jobPayloadBaseSchema.safeParse({ correlationId: 'x' }).success).toBe(false);
    expect(jobPayloadBaseSchema.safeParse({ businessId: base.businessId }).success).toBe(false);
    expect(jobPayloadBaseSchema.safeParse({ ...base, businessId: 'not-a-uuid' }).success).toBe(
      false,
    );
    expect(jobPayloadBaseSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(jobPayloadBaseSchema.safeParse({ ...base, correlationId: 'a:b' }).success).toBe(false);
  });
});

describe('job IDs', () => {
  const plain = jobType({
    name: 'test.plain',
    queue: 'default',
    actor: 'system',
    schema: jobPayloadBaseSchema,
  });
  const once = jobType({
    name: 'test.once',
    queue: 'default',
    actor: 'system',
    schema: jobPayloadBaseSchema.extend({ thingId: z.uuid() }),
    jobId: (p) => `test-once-${p.thingId}`,
  });

  it('are a new UUID v7 by default: never sequential (rule 5)', () => {
    const a = jobIdFor(plain, base);
    const b = jobIdFor(plain, base);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('are deterministic for jobs that must not run twice', () => {
    const thingId = randomUUID();
    expect(jobIdFor(once, { ...base, thingId })).toBe(`test-once-${thingId}`);
    expect(jobIdFor(once, { ...base, thingId })).toBe(jobIdFor(once, { ...base, thingId }));
  });

  it('refuse what BullMQ refuses (colons, integers) and anything long or unsafe', () => {
    expect(isValidJobId('email-invitation-1')).toBe(true);
    expect(isValidJobId('a:b')).toBe(false);
    expect(isValidJobId('123')).toBe(false);
    expect(isValidJobId('x'.repeat(201))).toBe(false);
    expect(isValidJobId('a b')).toBe(false);
    const bad = jobType({ ...once, name: 'test.bad', jobId: () => 'has:colon' });
    expect(() => jobIdFor(bad, { ...base, thingId: randomUUID() })).toThrow(/invalid job ID/);
  });
});

describe('default job options', () => {
  it('5 attempts with exponential backoff; failed jobs kept, completed cleaned up', () => {
    expect(DEFAULT_JOB_OPTIONS).toEqual({
      attempts: 5,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 86_400, count: 10_000 },
      removeOnFail: { age: 2_592_000 },
    });
  });
});
