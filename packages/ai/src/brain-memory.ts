/**
 * Search memory of the Business Brain (Week 2 plan day 8; D17).
 *
 * - `syncBrainMemory`: run by the `brain.changed` job after every accepted change. It turns the
 *   ACCEPTED Brain (field values in business_brain, accepted and not-deleted services, offers and
 *   audiences) into text pieces, embeds only the pieces whose text or model changed (task
 *   `memory.embed`, metered like every AI call) and replaces them in brain_chunks. Drafts are never
 *   read here, so they are never embedded.
 * - `searchBrain`: embeds a question with the same task and returns this business's nearest pieces.
 *
 * Both act on the business of the current context only: the Brain is read through the tenant client
 * (`ctx.db`) and the store binds `ctx.requireBusinessId()` in every statement.
 *
 * Overlapping runs (two edits in quick succession) are safe: each run repeats until what is stored
 * matches the Brain it reads last, and the store writes one business at a time.
 */
import { createHash } from 'node:crypto';
import {
  BRAIN_FIELDS,
  CHOICE_LISTS,
  type BrainFieldDefinition,
  type ChoiceListId,
  type OpeningHours,
} from '@marketing-os/contracts';
import { getContext, readStoredBrainFields } from '@marketing-os/core';
import type { BrainChunkHash, BrainMemoryStore, NewBrainChunk } from '@marketing-os/db';
import type { Ai } from './ai.js';

/** The embedding task (ai_feature_tiers / ai_model_defaults). */
export const BRAIN_MEMORY_TASK = 'memory.embed';
/** Longest piece of text embedded at once (characters). */
export const BRAIN_CHUNK_MAX_CHARS = 1500;
/** Pieces per embedding call (one call is one unit of the task). */
const EMBED_BATCH = 64;
/** Runs to reach a stored state that matches the Brain before giving up (the job is retried). */
const MAX_PASSES = 3;

export interface BrainMemoryDependencies {
  ai: Ai;
  store: BrainMemoryStore;
}

export interface BrainTextSource {
  /** `profile.description`, `service:<id>`, `offer:<id>`, `audience:<id>`. */
  sourceKey: string;
  text: string;
}

export interface BrainMemorySyncResult {
  /** Pieces embedded (new or changed). */
  embedded: number;
  /** Sources whose pieces were replaced or removed. */
  sourcesChanged: number;
}

export interface BrainSearchMatch {
  sourceKey: string;
  content: string;
  /** Cosine distance, 0 (same meaning) to 2. */
  distance: number;
}

function choiceLabel(list: ChoiceListId | undefined, value: string): string {
  if (list === undefined) return value;
  const options: readonly { value: string; label: string }[] = CHOICE_LISTS[list];
  return options.find((option) => option.value === value)?.label ?? value;
}

function openingHoursText(hours: OpeningHours): string {
  const days = hours.days.map((day) =>
    day.closed ? `${day.day} closed` : `${day.day} ${day.opens ?? ''}-${day.closes ?? ''}`,
  );
  return [days.join(', '), hours.note].filter((part) => part !== null && part !== '').join('. ');
}

/** The text of one accepted field value, e.g. `Industry: Clinic or health care`. */
export function fieldText(definition: BrainFieldDefinition, value: unknown): string {
  let text: string;
  switch (definition.type) {
    case 'choice':
      text = choiceLabel(definition.choices, String(value));
      break;
    case 'multiChoice':
      text = (value as string[]).map((item) => choiceLabel(definition.choices, item)).join(', ');
      break;
    case 'list':
    case 'colors':
      text = (value as string[]).join(', ');
      break;
    case 'boolean':
      text = value === true ? 'Yes' : 'No';
      break;
    case 'openingHours':
      text = openingHoursText(value as OpeningHours);
      break;
    default:
      text = String(value);
  }
  return `${definition.label}: ${text}`;
}

function formatMoney(amountMinor: bigint, currency: string): string {
  const major = amountMinor / 100n;
  const minor = (amountMinor % 100n).toString().padStart(2, '0');
  return `${currency} ${major.toString()}.${minor}`;
}

function dateText(date: Date | null): string | null {
  return date === null ? null : date.toISOString().slice(0, 10);
}

function lines(...parts: (string | null | undefined)[]): string {
  return parts
    .filter((part): part is string => part !== null && part !== undefined && part !== '')
    .join('\n');
}

/** Every accepted piece of the Brain of the current business, as text. Drafts are left out. */
export async function readBrainTextSources(): Promise<BrainTextSource[]> {
  const db = getContext().db;
  const accepted = { status: 'accepted', deletedAt: null } as const;
  const [brain, services, offers, audiences] = await Promise.all([
    db.businessBrain.findFirst({ select: { fields: true } }),
    db.brainService.findMany({ where: accepted, orderBy: { id: 'asc' } }),
    db.brainOffer.findMany({ where: accepted, orderBy: { id: 'asc' } }),
    db.brainAudience.findMany({ where: accepted, orderBy: { id: 'asc' } }),
  ]);
  const sources: BrainTextSource[] = [];
  const fields = readStoredBrainFields(brain?.fields);
  for (const definition of BRAIN_FIELDS) {
    const stored = fields[definition.key];
    if (stored === undefined) continue;
    sources.push({ sourceKey: definition.key, text: fieldText(definition, stored.value) });
  }
  for (const service of services) {
    const price =
      service.priceAmountMinor === null || service.priceCurrency === null
        ? null
        : formatMoney(service.priceAmountMinor, service.priceCurrency);
    sources.push({
      sourceKey: `service:${service.id}`,
      text: lines(
        `Service: ${service.name}`,
        service.description,
        price === null && service.priceNote === null
          ? null
          : `Price: ${[service.priceNote, price].filter((p) => p !== null).join(' ')}`,
      ),
    });
  }
  for (const offer of offers) {
    const from = dateText(offer.startsOn);
    const to = dateText(offer.endsOn);
    sources.push({
      sourceKey: `offer:${offer.id}`,
      text: lines(
        `Offer: ${offer.title}`,
        offer.description,
        from === null && to === null ? null : `Valid ${from ?? ''} to ${to ?? ''}`.trim(),
      ),
    });
  }
  for (const audience of audiences) {
    sources.push({
      sourceKey: `audience:${audience.id}`,
      text: lines(`Audience: ${audience.name}`, audience.description),
    });
  }
  return sources;
}

/** Splits text into pieces of at most BRAIN_CHUNK_MAX_CHARS, at a space or line break when possible. */
export function chunkText(text: string, max = BRAIN_CHUNK_MAX_CHARS): string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    const cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
    const at = cut > max / 2 ? cut : max;
    pieces.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest !== '') pieces.push(rest);
  return pieces;
}

export function contentHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

interface Piece {
  sourceKey: string;
  position: number;
  content: string;
  contentHash: string;
}

function piecesOf(sources: readonly BrainTextSource[]): Map<string, Piece[]> {
  const bySource = new Map<string, Piece[]>();
  for (const source of sources) {
    bySource.set(
      source.sourceKey,
      chunkText(source.text).map((content, position) => ({
        sourceKey: source.sourceKey,
        position,
        content,
        contentHash: contentHash(content),
      })),
    );
  }
  return bySource;
}

/** Sources whose stored pieces differ from the wanted ones (text, order or model), or are gone. */
function changedSources(
  wanted: Map<string, Piece[]>,
  stored: readonly BrainChunkHash[],
  model: string,
): string[] {
  const storedBySource = new Map<string, BrainChunkHash[]>();
  for (const row of stored) {
    const list = storedBySource.get(row.sourceKey) ?? [];
    list.push(row);
    storedBySource.set(row.sourceKey, list);
  }
  const changed: string[] = [];
  for (const [sourceKey, pieces] of wanted) {
    const have = (storedBySource.get(sourceKey) ?? []).sort((a, b) => a.position - b.position);
    const same =
      have.length === pieces.length &&
      have.every(
        (row, index) =>
          row.model === model &&
          row.position === index &&
          row.contentHash === pieces[index]?.contentHash,
      );
    if (!same) changed.push(sourceKey);
  }
  for (const sourceKey of storedBySource.keys()) {
    if (!wanted.has(sourceKey)) changed.push(sourceKey);
  }
  return changed;
}

/**
 * Brings brain_chunks in line with the accepted Brain of the current business. Embeds only what
 * changed; an unchanged Brain costs no AI call.
 */
export async function syncBrainMemory(
  deps: BrainMemoryDependencies,
  options: { jobId?: string } = {},
): Promise<BrainMemorySyncResult> {
  const businessId = getContext().requireBusinessId();
  const result: BrainMemorySyncResult = { embedded: 0, sourcesChanged: 0 };
  for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
    const model = await deps.ai.embeddingModel(BRAIN_MEMORY_TASK);
    const wanted = piecesOf(await readBrainTextSources());
    const changed = changedSources(wanted, await deps.store.listHashes(businessId), model);
    if (changed.length === 0) return result;

    const pieces = changed.flatMap((sourceKey) => wanted.get(sourceKey) ?? []);
    const chunks: NewBrainChunk[] = [];
    for (let start = 0; start < pieces.length; start += EMBED_BATCH) {
      const batch = pieces.slice(start, start + EMBED_BATCH);
      const embedded = await deps.ai.embed(BRAIN_MEMORY_TASK, {
        input: batch.map((piece) => piece.content),
        ...(options.jobId === undefined ? {} : { jobId: options.jobId }),
      });
      if (embedded.model !== model || embedded.vectors.length !== batch.length) {
        // The model setting changed during the run: start again with the new model.
        throw new Error('The embedding model changed while the Brain was being embedded.');
      }
      batch.forEach((piece, index) => {
        chunks.push({ ...piece, model, embedding: embedded.vectors[index] ?? [] });
      });
    }
    await deps.store.replaceSources(businessId, changed, chunks);
    result.embedded += chunks.length;
    result.sourcesChanged += changed.length;
  }
  throw new Error('The Brain kept changing while it was being embedded; the job will retry.');
}

/** The current business's Brain pieces nearest to the question, nearest first. */
export async function searchBrain(
  deps: BrainMemoryDependencies,
  query: string,
  options: { limit?: number; jobId?: string } = {},
): Promise<BrainSearchMatch[]> {
  const businessId = getContext().requireBusinessId();
  const text = query.trim();
  if (text === '') return [];
  const embedded = await deps.ai.embed(BRAIN_MEMORY_TASK, {
    input: [text],
    ...(options.jobId === undefined ? {} : { jobId: options.jobId }),
  });
  const vector = embedded.vectors[0];
  if (vector === undefined) return [];
  const matches = await deps.store.search(businessId, vector, options.limit ?? 8, embedded.model);
  return matches.map((match) => ({
    sourceKey: match.sourceKey,
    content: match.content,
    distance: match.distance,
  }));
}
