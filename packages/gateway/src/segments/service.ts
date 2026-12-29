/**
 * Saved segments for the API (D35; contracts shared/segments.ts): create, change, delete, count and preview. Every
 * change is logged with the actor; the log holds the name and which fields changed, never the rules' values (a city
 * or a text may name a person).
 *
 * Counts are kept for 30 seconds per process, under the business's ID, so a builder that asks after every change
 * does not count 50,000 contacts each time.
 */
import { createHash } from 'node:crypto';
import {
  SEGMENT_LIMITS,
  type ConsentChannel,
  type CreateSegmentRequest,
  type SegmentCount,
  type SegmentIssue,
  type SegmentRules,
  type UpdateSegmentRequest,
} from '@marketing-os/contracts';
import {
  actorNow,
  ConflictError,
  getContext,
  recordActivity,
  ValidationError,
} from '@marketing-os/core';
import {
  readWithoutJit,
  runSerializable,
  type Contact,
  type ContactSegment,
  type TenantTransaction,
} from '@marketing-os/db';
import { createTtlCache } from '../meta/ttl-cache.js';
import { findSegment, storedRules, usableFilter } from './audience.js';
import { segmentIssues } from './references.js';

export const SEGMENT_COUNT_CACHE_MS = 30_000;

export interface SegmentRow {
  row: ContactSegment;
  rules: SegmentRules;
  issues: SegmentIssue[];
}

export interface SegmentPage {
  cursor?: string | undefined;
  limit: number;
}

export interface Segments {
  list(page: SegmentPage): Promise<{ data: SegmentRow[]; nextCursor: string | null }>;
  get(segmentId: string): Promise<SegmentRow>;
  create(input: CreateSegmentRequest): Promise<SegmentRow>;
  update(segmentId: string, input: UpdateSegmentRequest): Promise<SegmentRow>;
  remove(segmentId: string): Promise<void>;
  count(segmentId: string, channel?: ConsentChannel): Promise<SegmentCount>;
  /** Newest first. */
  contacts(
    segmentId: string,
    page: SegmentPage,
  ): Promise<{ data: Contact[]; nextCursor: string | null }>;
  /** Rules that are not saved: 400 when they name something this business does not have. */
  preview(
    rules: SegmentRules,
    channel?: ConsentChannel,
  ): Promise<SegmentCount & { contacts: Contact[] }>;
}

const nameKey = (name: string) => name.normalize('NFC').toLowerCase();
const conflict = (reason: string, message: string) =>
  new ConflictError(message, { details: { reason } });

export function createSegments(options: { now?: () => Date } = {}): Segments {
  const now = options.now ?? (() => new Date());
  const counts = createTtlCache<SegmentCount>({
    ttlMs: SEGMENT_COUNT_CACHE_MS,
    maxEntries: 2000,
    now,
  });
  const db = () => getContext().db;

  async function withIssues(rows: readonly ContactSegment[]): Promise<SegmentRow[]> {
    const rules = rows.map(storedRules);
    const issues = rows.length === 0 ? [] : await segmentIssues(db(), rules);
    return rows.flatMap((row, i) => {
      const own = rules[i];
      return own === undefined ? [] : [{ row, rules: own, issues: issues[i] ?? [] }];
    });
  }
  async function one(row: ContactSegment): Promise<SegmentRow> {
    const [view] = await withIssues([row]);
    if (view === undefined) throw new Error('segment view missing');
    return view;
  }

  async function assertKnown(tx: TenantTransaction | ReturnType<typeof db>, rules: SegmentRules) {
    const [issues = []] = await segmentIssues(tx, [rules]);
    if (issues.length > 0) {
      throw new ValidationError('The request is invalid.', { details: { issues } });
    }
  }
  async function assertNameFree(tx: TenantTransaction, name: string, exceptId?: string) {
    const taken = await tx.contactSegment.findFirst({
      where: {
        nameKey: nameKey(name),
        deletedAt: null,
        ...(exceptId === undefined ? {} : { id: { not: exceptId } }),
      },
      select: { id: true },
    });
    if (taken !== null) {
      throw conflict('segment_name_taken', 'There is already a segment with this name.');
    }
  }
  const log = (
    tx: TenantTransaction,
    action: string,
    id: string,
    metadata: Record<string, string | boolean>,
  ) => recordActivity(action, { type: 'contact_segment', id }, null, metadata, tx);

  async function reachable(filter: object, channel: ConsentChannel) {
    // The same rule and order of reasons as consent.filterEligible, on the consent state kept on the contact.
    const address = channel === 'email' ? 'email' : 'phone';
    const consent = channel === 'email' ? 'emailConsent' : 'whatsappConsent';
    const inIt = (more: object) =>
      readWithoutJit(db(), (tx) => tx.contact.count({ where: { AND: [filter, more] } }));
    const has = { [address]: { not: null } };
    const [allowed, noAddress, noConsent, withdrawn] = await Promise.all([
      inIt({ ...has, [consent]: 'granted' }),
      inIt({ [address]: null }),
      inIt({ ...has, [consent]: null }),
      inIt({ ...has, [consent]: 'withdrawn' }),
    ]);
    return {
      channel,
      allowed,
      excluded: {
        ...(noAddress === 0 ? {} : { [`no_${address}`]: noAddress }),
        ...(noConsent === 0 ? {} : { no_consent: noConsent }),
        ...(withdrawn === 0 ? {} : { withdrawn }),
      },
    };
  }

  async function countOf(
    rules: SegmentRules,
    filter: object,
    at: Date,
    channel: ConsentChannel | undefined,
  ): Promise<SegmentCount> {
    const key = createHash('sha256')
      .update(JSON.stringify([getContext().requireBusinessId(), channel ?? null, rules]))
      .digest('hex');
    const kept = counts.get(key);
    if (kept !== undefined) return kept;
    const [count, reach] = await Promise.all([
      readWithoutJit(db(), (tx) => tx.contact.count({ where: filter })),
      channel === undefined ? null : reachable(filter, channel),
    ]);
    const result: SegmentCount = { count, reachable: reach, countedAt: at.toISOString() };
    counts.set(key, result);
    return result;
  }

  return {
    async list({ cursor, limit }) {
      // By name; the cursor is the last segment's ID. At most 100 segments: read, sorted, cut here.
      const rows = await db().contactSegment.findMany({
        where: { deletedAt: null },
        orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
      });
      const start = cursor === undefined ? 0 : rows.findIndex((row) => row.id === cursor) + 1;
      if (cursor !== undefined && start === 0) {
        throw new ValidationError('The cursor is invalid.');
      }
      const page = rows.slice(start, start + limit);
      return {
        data: await withIssues(page),
        nextCursor: start + limit < rows.length ? (page.at(-1)?.id ?? null) : null,
      };
    },

    async get(segmentId) {
      return one(await findSegment(db(), segmentId));
    },

    async create({ name, rules }) {
      const businessId = getContext().requireBusinessId();
      const actor = actorNow();
      const row = await runSerializable(db(), async (tx) => {
        await assertKnown(tx, rules);
        await assertNameFree(tx, name);
        const existing = await tx.contactSegment.count({ where: { deletedAt: null } });
        if (existing >= SEGMENT_LIMITS.perBusiness) {
          throw conflict(
            'segment_limit_reached',
            `A business can have ${String(SEGMENT_LIMITS.perBusiness)} segments. Delete one first.`,
          );
        }
        const created = await tx.contactSegment.create({
          data: {
            businessId,
            name,
            nameKey: nameKey(name),
            rules,
            createdByType: actor.type,
            createdByUserId: actor.userId,
          },
        });
        await log(tx, 'segment.created', created.id, { name });
        return created;
      });
      return one(row);
    },

    async update(segmentId, input) {
      const row = await runSerializable(db(), async (tx) => {
        const before = await findSegment(tx, segmentId);
        const { name, rules } = input;
        if (rules !== undefined) await assertKnown(tx, rules);
        if (name !== undefined) await assertNameFree(tx, name, before.id);
        const updated = await tx.contactSegment.update({
          where: { id: before.id },
          data: {
            ...(name === undefined ? {} : { name, nameKey: nameKey(name) }),
            ...(rules === undefined ? {} : { rules }),
          },
        });
        await log(tx, 'segment.updated', updated.id, {
          name: updated.name,
          nameChanged: name !== undefined && name !== before.name,
          rulesChanged: rules !== undefined,
        });
        return updated;
      });
      return one(row);
    },

    async remove(segmentId) {
      await runSerializable(db(), async (tx) => {
        const row = await findSegment(tx, segmentId);
        await tx.contactSegment.update({ where: { id: row.id }, data: { deletedAt: now() } });
        await log(tx, 'segment.deleted', row.id, { name: row.name });
      });
    },

    async count(segmentId, channel) {
      const at = now();
      const rules = storedRules(await findSegment(db(), segmentId));
      return countOf(rules, await usableFilter(db(), rules, at), at, channel);
    },

    async contacts(segmentId, { cursor, limit }) {
      const rules = storedRules(await findSegment(db(), segmentId));
      const filter = await usableFilter(db(), rules, now());
      const rows = await readWithoutJit(db(), (tx) =>
        tx.contact.findMany({
          where: { ...filter, ...(cursor === undefined ? {} : { id: { lt: cursor } }) },
          orderBy: { id: 'desc' },
          take: limit + 1,
        }),
      );
      const data = rows.slice(0, limit);
      return { data, nextCursor: rows.length > limit ? (data.at(-1)?.id ?? null) : null };
    },

    async preview(rules, channel) {
      const at = now();
      await assertKnown(db(), rules);
      const filter = await usableFilter(db(), rules, at);
      const [counted, contacts] = await Promise.all([
        countOf(rules, filter, at, channel),
        readWithoutJit(db(), (tx) =>
          tx.contact.findMany({
            where: filter,
            orderBy: { id: 'desc' },
            take: SEGMENT_LIMITS.previewContacts,
          }),
        ),
      ]);
      return { ...counted, contacts };
    },
  };
}
