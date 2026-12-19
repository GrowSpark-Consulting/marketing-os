/**
 * runSerializable's retry rules without a database: conflicts are retried after a jittered,
 * growing wait; other errors and the last attempt are thrown at once.
 */
import { Prisma } from './generated/prisma/client.js';
import { describe, expect, it } from 'vitest';
import type { TenantClient } from './tenant.js';
import {
  runSerializable,
  SERIALIZABLE_ATTEMPTS,
  SERIALIZABLE_RETRY_BASE_MS,
  SERIALIZABLE_RETRY_CAP_MS,
  serializableRetryDelayMs,
} from './transactions.js';

function conflict(): Error {
  return new Prisma.PrismaClientKnownRequestError('write conflict', {
    code: 'P2034',
    clientVersion: 'test',
  });
}

/** A client whose transactions throw `errors` in turn, then succeed with 'done'. */
function fakeClient(errors: Error[]) {
  let calls = 0;
  const client = {
    $transaction: () => {
      calls += 1;
      const error = errors.shift();
      return error === undefined ? Promise.resolve('done') : Promise.reject(error);
    },
  } as unknown as TenantClient;
  return { client, calls: () => calls };
}

describe('serializableRetryDelayMs', () => {
  it('waits at most the base, doubling per retry up to the cap', () => {
    const top = () => 0.999_999;
    expect(serializableRetryDelayMs(1, top)).toBe(SERIALIZABLE_RETRY_BASE_MS - 1);
    expect(serializableRetryDelayMs(2, top)).toBe(SERIALIZABLE_RETRY_BASE_MS * 2 - 1);
    expect(serializableRetryDelayMs(30, top)).toBe(SERIALIZABLE_RETRY_CAP_MS - 1);
    expect(serializableRetryDelayMs(3, () => 0)).toBe(0);
  });
});

describe('runSerializable retries', () => {
  it('retries a conflict after a wait and returns the result', async () => {
    const waits: number[] = [];
    const { client, calls } = fakeClient([conflict(), conflict()]);
    const result = await runSerializable(client, () => Promise.resolve('unused'), undefined, {
      wait: (ms) => Promise.resolve(waits.push(ms)),
      random: () => 0.5,
    });
    expect(result).toBe('done');
    expect(calls()).toBe(3);
    expect(waits).toEqual([
      Math.floor(SERIALIZABLE_RETRY_BASE_MS * 0.5),
      Math.floor(SERIALIZABLE_RETRY_BASE_MS * 2 * 0.5),
    ]);
  });

  it('retries SQLSTATE 40001 and 40P01 from the driver adapter (contact writes, day 11)', async () => {
    const sqlstate = (originalCode: string) =>
      Object.assign(new Error('could not serialize access'), {
        name: 'DriverAdapterError',
        cause: { kind: 'postgres', originalCode },
      });
    const { client, calls } = fakeClient([sqlstate('40001'), sqlstate('40P01')]);
    const result = await runSerializable(client, () => Promise.resolve('unused'), undefined, {
      wait: () => Promise.resolve(),
    });
    expect(result).toBe('done');
    expect(calls()).toBe(3);
    // Another SQLSTATE (a unique violation) is not retried.
    const other = fakeClient([sqlstate('23505')]);
    await expect(
      runSerializable(other.client, () => Promise.resolve(), undefined, {
        wait: () => Promise.resolve(),
      }),
    ).rejects.toThrow('could not serialize access');
    expect(other.calls()).toBe(1);
  });

  it('throws the conflict after the last attempt', async () => {
    const { client, calls } = fakeClient(
      Array.from({ length: SERIALIZABLE_ATTEMPTS }, () => conflict()),
    );
    await expect(
      runSerializable(client, () => Promise.resolve(), undefined, {
        wait: () => Promise.resolve(),
      }),
    ).rejects.toMatchObject({ code: 'P2034' });
    expect(calls()).toBe(SERIALIZABLE_ATTEMPTS);
  });

  it('never retries another error', async () => {
    const { client, calls } = fakeClient([new Error('boom')]);
    await expect(runSerializable(client, () => Promise.resolve())).rejects.toThrow('boom');
    expect(calls()).toBe(1);
  });
});
