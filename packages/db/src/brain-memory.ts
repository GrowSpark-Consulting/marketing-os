/**
 * Search memory of the Business Brain (Week 2 plan day 8; D17): pieces of accepted Brain text with
 * their embedding in `brain_chunks` (pgvector in the `extensions` schema).
 *
 * Prisma cannot write or read a vector column, so inserts and searches are raw SQL here, inside
 * packages/db (CLAUDE.md rule 3):
 * - every statement binds the business ID and filters by it; reads go through queryRawForBusiness,
 *   which also checks that every returned row has that business_id;
 * - the SQL names the schema (`extensions.vector`, `OPERATOR(extensions.<=>)`), so it never depends
 *   on search_path;
 * - search is exact (cosine distance over that business's chunks, no HNSW index: D17), so it can
 *   never return another business's chunk and never misses a small business's chunks.
 */
import { randomUUIDv7 } from 'node:crypto';
import type { PrismaClient } from './client.js';
import { Prisma } from './generated/prisma/client.js';
import { queryRawForBusiness } from './raw.js';
import { normaliseBusinessId } from './tenant.js';

/** Dimension of the `embedding` column (text-embedding-3-small, ai_model_defaults `memory.embed`). */
export const BRAIN_EMBEDDING_DIMENSIONS = 1536;

export interface BrainChunkHash {
  sourceKey: string;
  position: number;
  contentHash: string;
  model: string;
}

export interface NewBrainChunk {
  sourceKey: string;
  position: number;
  content: string;
  contentHash: string;
  model: string;
  embedding: readonly number[];
}

export interface BrainChunkMatch {
  id: string;
  sourceKey: string;
  position: number;
  content: string;
  /** Cosine distance, 0 (same direction) to 2. */
  distance: number;
}

export interface BrainMemoryStore {
  /** What is stored now, to embed only changed text. */
  listHashes(businessId: string): Promise<BrainChunkHash[]>;
  /**
   * In one transaction: removes every chunk of the given sources, then inserts the new chunks (whose
   * sources must be among them). A source with no new chunks is simply removed.
   */
  replaceSources(
    businessId: string,
    sourceKeys: readonly string[],
    chunks: readonly NewBrainChunk[],
  ): Promise<void>;
  /**
   * The `limit` nearest chunks of this business to the embedding, nearest first. Only chunks embedded
   * with `model`: vectors of different models cannot be compared.
   */
  search(
    businessId: string,
    embedding: readonly number[],
    limit: number,
    model: string,
  ): Promise<BrainChunkMatch[]>;
}

export class BrainMemoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrainMemoryError';
  }
}

/** `[0.1,0.2,…]`: the text form pgvector reads. Refuses a wrong length or a non-finite number. */
export function vectorLiteral(embedding: readonly number[]): string {
  if (embedding.length !== BRAIN_EMBEDDING_DIMENSIONS) {
    throw new BrainMemoryError(
      `An embedding has ${String(BRAIN_EMBEDDING_DIMENSIONS)} numbers, not ${String(embedding.length)}.`,
    );
  }
  for (const value of embedding) {
    if (!Number.isFinite(value))
      throw new BrainMemoryError('An embedding holds only finite numbers.');
  }
  return `[${embedding.join(',')}]`;
}

const MAX_SEARCH_LIMIT = 50;

export function createBrainMemoryStore(prisma: PrismaClient): BrainMemoryStore {
  return {
    async listHashes(businessId) {
      const id = normaliseBusinessId(businessId);
      const rows = await prisma.brainChunk.findMany({
        where: { businessId: id },
        select: { sourceKey: true, position: true, contentHash: true, model: true },
        orderBy: [{ sourceKey: 'asc' }, { position: 'asc' }],
      });
      return rows;
    },

    async replaceSources(businessId, sourceKeys, chunks) {
      const id = normaliseBusinessId(businessId);
      const sources = new Set(sourceKeys);
      for (const chunk of chunks) {
        if (!sources.has(chunk.sourceKey)) {
          throw new BrainMemoryError('Every new chunk must belong to a source being replaced.');
        }
      }
      // Validate every vector before touching the table.
      const literals = chunks.map((chunk) => vectorLiteral(chunk.embedding));
      if (sources.size === 0) return;
      await prisma.$transaction(async (tx) => {
        // One writer per business at a time: two overlapping runs cannot both insert a source.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`brain_chunks:${id}`}, 0))`;
        await tx.brainChunk.deleteMany({
          where: { businessId: id, sourceKey: { in: [...sources] } },
        });
        for (const [index, chunk] of chunks.entries()) {
          await tx.$executeRaw`
            INSERT INTO brain_chunks
              (id, business_id, source_key, position, content, content_hash, model, embedding, created_at, updated_at)
            VALUES
              (${randomUUIDv7()}::uuid, ${id}::uuid, ${chunk.sourceKey}, ${chunk.position},
               ${chunk.content}, ${chunk.contentHash}, ${chunk.model},
               ${literals[index]}::extensions.vector, now(), now())`;
        }
      });
    },

    async search(businessId, embedding, limit, model) {
      const id = normaliseBusinessId(businessId);
      const take = Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.floor(limit)));
      const rows = await queryRawForBusiness<{
        business_id: string;
        id: string;
        source_key: string;
        position: number;
        content: string;
        distance: number;
      }>(
        prisma,
        id,
        Prisma.sql`
          SELECT business_id, id, source_key, position, content,
                 (embedding OPERATOR(extensions.<=>) ${vectorLiteral(embedding)}::extensions.vector)::float8 AS distance
            FROM brain_chunks
           WHERE business_id = ${id}::uuid
             AND model = ${model}
           ORDER BY distance, id
           LIMIT ${take}`,
      );
      return rows.map((row) => ({
        id: row.id,
        sourceKey: row.source_key,
        position: row.position,
        content: row.content,
        distance: row.distance,
      }));
    },
  };
}
