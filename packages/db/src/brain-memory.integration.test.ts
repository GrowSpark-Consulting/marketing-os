/**
 * Brain search memory against the real PostgreSQL + pgvector (Week 2 plan day 8; D17): the vector
 * search never returns another business's chunks, even when they are the exact match; replacing a
 * source removes its old chunks; malformed vectors are refused before anything is written.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BRAIN_EMBEDDING_DIMENSIONS,
  BrainMemoryError,
  createBrainMemoryStore,
  type NewBrainChunk,
} from './brain-memory.js';
import { createPrismaClient } from './client.js';
import { BUSINESS_A, BUSINESS_B, seedTestBusinesses } from './seed-businesses.js';
import { TenantIsolationError } from './tenant.js';

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === '') {
  throw new Error('DATABASE_URL is not set. Start Docker (pnpm infra:up) and create .env.');
}

const prisma = createPrismaClient({ connectionString: databaseUrl });
const store = createBrainMemoryStore(prisma);
const run = randomUUID().slice(0, 8);

/** A unit vector along one axis. */
function axis(index: number): number[] {
  const vector = new Array<number>(BRAIN_EMBEDDING_DIMENSIONS).fill(0);
  vector[index] = 1;
  return vector;
}

function chunk(
  sourceKey: string,
  content: string,
  embedding: number[],
  position = 0,
): NewBrainChunk {
  return {
    sourceKey,
    position,
    content,
    contentHash: content.padEnd(64, '0').slice(0, 64),
    model: 'test-embedding',
    embedding,
  };
}

const sourceA = `test:${run}:a`;
const sourceB = `test:${run}:b`;

beforeAll(async () => {
  await seedTestBusinesses(prisma);
  await store.replaceSources(
    BUSINESS_A.id,
    [sourceA],
    [chunk(sourceA, `A ${run} near`, axis(1), 0), chunk(sourceA, `A ${run} far`, axis(2), 1)],
  );
  // Business B holds the exact match of the query below.
  await store.replaceSources(BUSINESS_B.id, [sourceB], [chunk(sourceB, `B ${run} exact`, axis(0))]);
});

afterAll(async () => {
  await prisma.brainChunk.deleteMany({ where: { sourceKey: { in: [sourceA, sourceB] } } });
  await prisma.$disconnect();
});

describe('brain memory (pgvector)', () => {
  it("never returns another business's chunk, even the exact match", async () => {
    const query = axis(0).map((value, index) => (index === 1 ? 0.5 : value));
    const matches = await store.search(BUSINESS_A.id, query, 50, 'test-embedding');
    expect(matches.some((match) => match.content.startsWith('B '))).toBe(false);
    const mine = matches.filter((match) => match.sourceKey === sourceA);
    expect(mine.map((match) => match.content)).toEqual([`A ${run} near`, `A ${run} far`]);
    expect(mine[0]?.distance).toBeLessThan(mine[1]?.distance ?? 0);

    const forB = await store.search(BUSINESS_B.id, axis(0), 5, 'test-embedding');
    expect(forB.find((match) => match.sourceKey === sourceB)?.distance).toBeCloseTo(0, 6);
    expect(forB.some((match) => match.content.startsWith('A '))).toBe(false);
  });

  it('replaces a source atomically and lists hashes per business', async () => {
    await store.replaceSources(BUSINESS_A.id, [sourceA], [chunk(sourceA, `A ${run} new`, axis(3))]);
    const hashes = (await store.listHashes(BUSINESS_A.id)).filter((h) => h.sourceKey === sourceA);
    expect(hashes).toHaveLength(1);
    expect((await store.listHashes(BUSINESS_B.id)).some((h) => h.sourceKey === sourceA)).toBe(
      false,
    );
  });

  it('refuses a malformed vector, a chunk outside the replaced sources and a bad business ID', async () => {
    await expect(
      store.replaceSources(BUSINESS_A.id, [sourceA], [chunk(sourceA, 'short', [1, 2, 3])]),
    ).rejects.toThrow(BrainMemoryError);
    const nan = axis(0);
    nan[5] = Number.NaN;
    await expect(store.search(BUSINESS_A.id, nan, 5, 'test-embedding')).rejects.toThrow(
      BrainMemoryError,
    );
    await expect(
      store.replaceSources(BUSINESS_A.id, [sourceA], [chunk(sourceB, 'other', axis(0))]),
    ).rejects.toThrow(BrainMemoryError);
    await expect(store.search('not-a-uuid', axis(0), 5, 'test-embedding')).rejects.toThrow(
      TenantIsolationError,
    );
    // The failed calls left the stored chunk alone.
    expect(
      (await store.listHashes(BUSINESS_A.id)).filter((h) => h.sourceKey === sourceA),
    ).toHaveLength(1);
  });
});
