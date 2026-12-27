/**
 * The platform store against the real PostgreSQL: the one setting code may write (the AI pause flag)
 * is saved, read, replaced and deleted, and nothing else can be written.
 *
 * The flag is one row for the whole deployment and other test files run at the same time on this
 * database, so everything happens in a transaction that is rolled back: nobody else ever sees it.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { createPrismaClient, type PrismaClient } from './client.js';
import { createPlatformStore, type PlatformStore } from './platform.js';

const connectionString = process.env.DATABASE_URL;
if (connectionString === undefined || connectionString === '') {
  throw new Error('DATABASE_URL is not set (see .env.example).');
}
const prisma: PrismaClient = createPrismaClient({ connectionString });
afterAll(() => prisma.$disconnect());

class RollBack extends Error {}

async function inRolledBackTransaction(work: (store: PlatformStore) => Promise<void>) {
  await prisma
    .$transaction(async (tx) => {
      await work(createPlatformStore(tx as PrismaClient));
      throw new RollBack();
    })
    .catch((error: unknown) => {
      if (!(error instanceof RollBack)) throw error;
    });
}

describe('the platform store', () => {
  it('saves, replaces and deletes the AI pause flag', async () => {
    const before = await createPlatformStore(prisma).getSetting('ai.paused');
    await inRolledBackTransaction(async (store) => {
      await store.setSetting('ai.paused', { since: '2026-12-16T00:00:00.000Z' });
      expect(await store.getSetting('ai.paused')).toEqual({ since: '2026-12-16T00:00:00.000Z' });
      await store.setSetting('ai.paused', { since: '2026-12-17T00:00:00.000Z', code: 'x' });
      expect(await store.getSetting('ai.paused')).toEqual({
        since: '2026-12-17T00:00:00.000Z',
        code: 'x',
      });
      await store.deleteSetting('ai.paused');
      expect(await store.getSetting('ai.paused')).toBeUndefined();
    });
    expect(await createPlatformStore(prisma).getSetting('ai.paused')).toEqual(before);
  });

  it('refuses to write any other setting', async () => {
    const store = createPlatformStore(prisma);
    await expect(store.setSetting('auth.policy' as 'ai.paused', {})).rejects.toThrow(
      'cannot be written at run time',
    );
    await expect(store.deleteSetting('auth.policy' as 'ai.paused')).rejects.toThrow(
      'cannot be written at run time',
    );
  });
});
