/**
 * Who a segment reaches (D35): the shared helpers for everything that sends to a segment (WhatsApp broadcasts, email
 * campaigns). Senders never query contacts themselves.
 *
 *   for await (const batch of segments.resolve(ctx, segmentId, { channel })) …     who is in it now
 *   const snapshot = await segments.snapshot(ctx, { segmentId, channel });          the list an approval is about
 *   for await (const batch of segments.snapshotRecipients(ctx, snapshot.id)) …      the same list, at send time
 *
 * - Every batch went through `consent.filterEligible` for the channel; `excluded` counts the others by reason.
 * - A snapshot is what was approved: nobody is added later. Who withdrew consent, was deleted or lost the address
 *   since then is left out when sending.
 * - A segment that names something that is gone is refused (409 `segment_needs_attention`), never widened.
 */
import { randomUUIDv7 } from 'node:crypto';
import {
  consentChannelSchema,
  segmentRulesSchema,
  type ConsentChannel,
  type SegmentExclusions,
  type SegmentRules,
} from '@marketing-os/contracts';
import {
  ACTIVE,
  actorNow,
  businessFacts,
  ConflictError,
  ContextError,
  getContext,
  isUuid,
  NotFoundError,
  recordActivity,
  type ContactsDb,
  type ExecutionContext,
} from '@marketing-os/core';
import { readWithoutJit, type ContactSegment } from '@marketing-os/db';
import { contactConsent, exclusionCounts } from '../consent.js';
import { compileSegmentRules } from './compile.js';
import { segmentIssues } from './references.js';

const DEFAULT_BATCH = 1000;
const MAX_BATCH = 5000;

export interface RecipientBatch {
  /** Who may be messaged on the channel right now. May be empty: go on with the next batch. */
  contactIds: string[];
  /** The others of this batch, by reason. */
  excluded: SegmentExclusions;
}

export interface BatchOptions {
  /** Contacts read at a time (1 to 5,000; default 1,000). */
  batchSize?: number;
}

export interface ResolveOptions extends BatchOptions {
  channel: ConsentChannel;
  /** What "within 7 days" counts from. Default: now. */
  now?: Date;
}

export interface SegmentSnapshot {
  id: string;
  segmentId: string;
  segmentName: string;
  channel: ConsentChannel;
  /** Contacts in the segment when the snapshot was made. */
  matched: number;
  /** How many of them are on the list: the number an approval shows. */
  recipients: number;
  excluded: SegmentExclusions;
  createdAt: Date;
}

/** The rules of a stored segment. */
export const storedRules = (row: Pick<ContactSegment, 'rules'>): SegmentRules =>
  segmentRulesSchema.parse(row.rules);

/** A segment that is there, or 404. */
export async function findSegment(db: ContactsDb, segmentId: string): Promise<ContactSegment> {
  if (!isUuid(segmentId)) throw new NotFoundError();
  const row = await db.contactSegment.findFirst({ where: { id: segmentId, deletedAt: null } });
  if (row === null) throw new NotFoundError();
  return row;
}

/** The contacts of these rules, as a filter; 409 when they name something that is gone. */
export async function usableFilter(
  db: ContactsDb,
  rules: SegmentRules,
  now: Date,
): Promise<{ deletedAt: null; eraseRequestedAt: null; AND: object[] }> {
  const [[issues = []], facts] = await Promise.all([segmentIssues(db, [rules]), businessFacts(db)]);
  if (issues.length > 0) {
    throw new ConflictError(
      'This segment uses a tag, field or campaign that no longer exists. Change the segment first.',
      { details: { reason: 'segment_needs_attention', issues } },
    );
  }
  return { ...ACTIVE, AND: [compileSegmentRules(rules, { now, timezone: facts.timezone })] };
}

/** Everything here works in the current context: a stored one of another request must not slip in. */
function assertCurrent(ctx: ExecutionContext): void {
  if (ctx.requireBusinessId() !== getContext().requireBusinessId()) {
    throw new ContextError('segments: this is not the current context.');
  }
}

function sizeOf({ batchSize = DEFAULT_BATCH }: BatchOptions): number {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH) {
    throw new RangeError(`batchSize: 1 to ${String(MAX_BATCH)}.`);
  }
  return batchSize;
}

async function eligible(ids: readonly string[], channel: ConsentChannel): Promise<RecipientBatch> {
  const result = await contactConsent.filterEligible(ids, channel);
  return { contactIds: result.allowed, excluded: exclusionCounts(result) };
}

async function* resolveSegment(
  ctx: ExecutionContext,
  segmentId: string,
  options: ResolveOptions,
): AsyncGenerator<RecipientBatch, void, undefined> {
  assertCurrent(ctx);
  const channel = consentChannelSchema.parse(options.channel);
  const take = sizeOf(options);
  const segment = await findSegment(ctx.db, segmentId);
  const filter = await usableFilter(ctx.db, storedRules(segment), options.now ?? new Date());
  let after: string | undefined;
  for (;;) {
    const from = after;
    const rows = await readWithoutJit(ctx.db, (tx) =>
      tx.contact.findMany({
        where: { ...filter, ...(from === undefined ? {} : { id: { gt: from } }) },
        select: { id: true },
        orderBy: { id: 'asc' },
        take,
      }),
    );
    if (rows.length > 0)
      yield await eligible(
        rows.map((row) => row.id),
        channel,
      );
    after = rows.at(-1)?.id;
    if (rows.length < take) return;
  }
}

export function addExclusions(
  total: SegmentExclusions,
  more: SegmentExclusions,
): SegmentExclusions {
  const sum = { ...total };
  for (const [reason, count] of Object.entries(more) as [keyof SegmentExclusions, number][]) {
    sum[reason] = (sum[reason] ?? 0) + count;
  }
  return sum;
}

export const totalExcluded = (excluded: SegmentExclusions) =>
  Object.values(excluded).reduce((sum: number, count) => sum + (count ?? 0), 0);

async function snapshotSegment(
  ctx: ExecutionContext,
  input: { segmentId: string; channel: ConsentChannel; now?: Date },
): Promise<SegmentSnapshot> {
  assertCurrent(ctx);
  const businessId = ctx.requireBusinessId();
  const segment = await findSegment(ctx.db, input.segmentId);
  const contactIds: string[] = [];
  let excluded: SegmentExclusions = {};
  for await (const batch of resolveSegment(ctx, segment.id, { ...input, batchSize: MAX_BATCH })) {
    contactIds.push(...batch.contactIds);
    excluded = addExclusions(excluded, batch.excluded);
  }
  const actor = actorNow();
  const row = await ctx.db.$transaction(
    async (tx) => {
      const created = await tx.segmentSnapshot.create({
        data: {
          id: randomUUIDv7(),
          businessId,
          segmentId: segment.id,
          segmentName: segment.name,
          rules: storedRules(segment),
          channel: input.channel,
          matchedCount: contactIds.length + totalExcluded(excluded),
          recipientCount: contactIds.length,
          excluded,
          createdByType: actor.type,
          createdByUserId: actor.userId,
        },
      });
      for (let start = 0; start < contactIds.length; start += MAX_BATCH) {
        await tx.segmentSnapshotRecipient.createMany({
          data: contactIds
            .slice(start, start + MAX_BATCH)
            .map((contactId) => ({ businessId, snapshotId: created.id, contactId })),
        });
      }
      await recordActivity(
        'segment.snapshot_created',
        { type: 'contact_segment', id: segment.id },
        ctx.actorType === 'ai' ? 'The list of recipients for a message to this segment.' : null,
        {
          snapshotId: created.id,
          channel: input.channel,
          recipients: contactIds.length,
          excluded: totalExcluded(excluded),
        },
        tx,
      );
      return created;
    },
    { timeout: 120_000 },
  );
  return toSnapshot(row);
}

function toSnapshot(row: {
  id: string;
  segmentId: string;
  segmentName: string;
  channel: string;
  matchedCount: number;
  recipientCount: number;
  excluded: unknown;
  createdAt: Date;
}): SegmentSnapshot {
  return {
    id: row.id,
    segmentId: row.segmentId,
    segmentName: row.segmentName,
    channel: consentChannelSchema.parse(row.channel),
    matched: row.matchedCount,
    recipients: row.recipientCount,
    excluded: row.excluded as SegmentExclusions,
    createdAt: row.createdAt,
  };
}

async function getSnapshot(ctx: ExecutionContext, snapshotId: string): Promise<SegmentSnapshot> {
  assertCurrent(ctx);
  if (!isUuid(snapshotId)) throw new NotFoundError();
  const row = await ctx.db.segmentSnapshot.findFirst({ where: { id: snapshotId } });
  if (row === null) throw new NotFoundError();
  return toSnapshot(row);
}

async function* snapshotRecipients(
  ctx: ExecutionContext,
  snapshotId: string,
  options: BatchOptions = {},
): AsyncGenerator<RecipientBatch, void, undefined> {
  const take = sizeOf(options);
  const { id, channel } = await getSnapshot(ctx, snapshotId);
  let after: string | undefined;
  for (;;) {
    const rows = await ctx.db.segmentSnapshotRecipient.findMany({
      where: { snapshotId: id, ...(after === undefined ? {} : { contactId: { gt: after } }) },
      select: { contactId: true },
      orderBy: { contactId: 'asc' },
      take,
    });
    if (rows.length > 0)
      yield await eligible(
        rows.map((row) => row.contactId),
        channel,
      );
    after = rows.at(-1)?.contactId;
    if (rows.length < take) return;
  }
}

/** Segments for modules that send. */
export const segments = {
  resolve: resolveSegment,
  snapshot: snapshotSegment,
  getSnapshot,
  snapshotRecipients,
};
