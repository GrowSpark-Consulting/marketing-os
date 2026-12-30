/**
 * Writes one batch of an import (Week 2 plan day 12; D19, D24), inside one serializable transaction
 * together with the import's resume point and counts, so a retried job never imports a row twice:
 * the update of `processed_rows` only matches when it still equals the batch start.
 *
 * Matching, creating, filling and duplicate flags are `findOrCreateContacts` of @marketing-os/core, the
 * same path as Meta leads and the public forms (D26). What it does for an import:
 * - Matching: phone first, else email, against active contacts and the rows of this batch.
 * - A contact this import created (an earlier batch) or an earlier row of this batch: always merged
 *   (empty fields filled), whatever the match rule.
 * - Another existing contact: `fill_empty` fills empty fields, adds tags and the import tag, and adds
 *   consent only on a channel with no record yet; `skip` leaves it alone; `create_duplicate` creates a
 *   new contact and flags the pair (flagDuplicates).
 * - Phone matches one contact and email another: the phone match is updated and the pair flagged.
 * - New contacts: source `import`, timeline `contact.created` { source: import, importId } and
 *   `contact.imported`. No lead events: imports never count as new leads (docs/events).
 * - Consent `consented`: a `granted` record, source `import`, for contacts with an address on that
 *   channel. Never a withdrawal, never over an existing record.
 */
import {
  importConsentStatement,
  type ConsentChannel,
  type ContactImportMatchRule,
} from '@marketing-os/contracts';
import {
  actorNow,
  findOrCreateContacts,
  getContext,
  grantConsents,
  resolveTags,
  touchData,
  type MatchedContact,
  type TouchFacts,
} from '@marketing-os/core';
import { runSerializable, type TenantTransaction } from '@marketing-os/db';
import type { ImportRecord, RowIssue } from './import-values.js';

export interface ConsentPlan {
  whatsapp: { basis: string; note: string | null };
  email: { basis: string; note: string | null };
}

export interface BatchInput {
  importId: string;
  fileName: string;
  /** processed_rows before this batch (the resume point). */
  start: number;
  records: readonly ImportRecord[];
  matchRule: ContactImportMatchRule;
  consent: ConsentPlan;
  importTagName: string;
  currency: string;
  now: Date;
  /** For tests: a serializable attempt may take this long. */
  timeoutMs?: number;
}

export interface BatchCounts {
  created: number;
  updated: number;
  skipped: number;
  duplicates: number;
  failed: number;
  notes: number;
}

/** The batch was already written (another run moved the resume point): nothing was changed. */
export class BatchAlreadyWrittenError extends Error {
  override readonly name = 'BatchAlreadyWrittenError';
}

/** The approved statement (D19), then what the person wrote about how and when they agreed. */
const consentWording = (channel: ConsentChannel, businessName: string, note: string | null) =>
  `${importConsentStatement(channel, businessName)} ${note ?? ''}`.trim().slice(0, 1000);

export async function writeImportBatch(input: BatchInput): Promise<BatchCounts> {
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();
  return runSerializable(ctx.db, (tx) => writeBatch(tx, businessId, input), undefined, {
    timeoutMs: input.timeoutMs ?? 120_000,
  });
}

async function writeBatch(
  tx: TenantTransaction,
  businessId: string,
  input: BatchInput,
): Promise<BatchCounts> {
  const counts: BatchCounts = {
    created: 0,
    updated: 0,
    skipped: 0,
    duplicates: 0,
    failed: 0,
    notes: 0,
  };
  const issues: { rowNumber: number; issue: RowIssue; rowFailed: boolean }[] = [];
  const ok = input.records.filter((record) => !record.failed);

  // Contacts an earlier batch of this import created are merged into, whatever the match rule.
  const madeByThisImport = async (contactIds: readonly string[]) => {
    const rows = await tx.contactEvent.findMany({
      where: {
        contactId: { in: [...contactIds] },
        type: 'contact.created',
        data: { path: ['importId'], equals: input.importId },
      },
      select: { contactId: true },
    });
    return new Set(rows.map((row) => row.contactId));
  };
  // An import is a touch, never a lead (D24, D34).
  const touch: TouchFacts = {
    source: 'import',
    ref: `import:${input.importId}`,
    occurredAt: input.now,
  };
  const results = await findOrCreateContacts(tx, ok, {
    touch,
    source: 'import',
    matchRule: input.matchRule,
    alwaysFill: madeByThisImport,
    createdData: { importId: input.importId },
    currency: input.currency,
    at: input.now,
  });

  // What each row did: the counts, the notes, and the tags for its contact.
  const tagsOf = new Map<string, { contact: MatchedContact; tags: Set<string> }>();
  const matches = new Map(ok.map((record, i) => [record, results[i]]));
  for (const record of input.records) {
    const rowIssues = [...record.issues];
    const result = matches.get(record);
    if (result === undefined) {
      counts.failed += 1;
    } else {
      if (result.outcome === 'created' || result.outcome === 'created_duplicate') {
        counts.created += 1;
      }
      if (result.outcome === 'skipped') counts.skipped += 1;
      if (result.outcome === 'matched' && result.first) counts.updated += 1;
      if (result.outcome === 'created_duplicate' || result.flaggedPair) counts.duplicates += 1;
      for (const key of result.kept) {
        rowIssues.push({
          column: key === 'phone' ? 'Phone' : 'Email',
          value: record[key],
          code: 'kept_existing',
        });
      }
      if (result.outcome !== 'skipped') {
        const { contact } = result;
        const entry = tagsOf.get(contact.id) ?? { contact, tags: new Set<string>() };
        for (const tag of record.tags) entry.tags.add(tag);
        tagsOf.set(contact.id, entry);
      }
    }
    for (const issue of rowIssues)
      issues.push({ rowNumber: record.rowNumber, issue, rowFailed: record.failed });
  }

  // ---- What only an import adds: tags, its timeline entry, consent ------------------------------------
  const touched = [...tagsOf.values()];

  // Tags: the row's tags and the import tag, on every new or touched contact.
  const tagNames = new Set<string>([input.importTagName]);
  for (const t of touched) for (const tag of t.tags) tagNames.add(tag);
  const tags: Map<string, { id: string; name: string }> =
    touched.length === 0
      ? new Map<string, { id: string; name: string }>()
      : await resolveTags(tx, [...tagNames]);
  const tagId = (name: string) => tags.get(name.trim().toLowerCase())?.id;
  const importTagId = tagId(input.importTagName);
  const links = touched.flatMap((t) =>
    [
      ...new Set(
        [...t.tags, input.importTagName].map(tagId).filter((id): id is string => id !== undefined),
      ),
    ].map((id) => ({ businessId, contactId: t.contact.id, tagId: id })),
  );
  if (links.length > 0) await tx.contactTagLink.createMany({ data: links, skipDuplicates: true });

  // Timeline (values live here; the activity log gets counts only).
  if (touched.length > 0) {
    const actor = actorNow();
    await tx.contactEvent.createMany({
      data: touched.map(({ contact, tags: rowTags }) => ({
        businessId,
        contactId: contact.id,
        type: 'contact.imported',
        actorType: actor.type,
        actorUserId: actor.userId,
        data: {
          importId: input.importId,
          fileName: input.fileName,
          ...(contact.isNew ? {} : { filled: [...contact.filled] }),
          tags: [...rowTags, input.importTagName],
          ...(contact.touchId === null ? {} : { touch: touchData(contact.touchId, touch) }),
        },
        occurredAt: input.now,
      })),
    });
  }

  // Consent: granted on channels the user confirmed, only where there is no record yet.
  const channels = (['whatsapp', 'email'] as const).filter(
    (c) => input.consent[c].basis === 'consented',
  );
  const business =
    channels.length === 0 ? null : await tx.business.findFirst({ select: { name: true } });
  await grantConsents(
    tx,
    touched.flatMap(({ contact }) =>
      channels.flatMap((channel) =>
        (channel === 'whatsapp' ? contact.phone : contact.email) === null
          ? []
          : [
              {
                contactId: contact.id,
                channel,
                wording: consentWording(channel, business?.name ?? '', input.consent[channel].note),
                source: 'import' as const,
              },
            ],
      ),
    ),
    { onlyWithoutRecord: true, at: input.now },
  );

  if (issues.length > 0) {
    await tx.contactImportIssue.createMany({
      data: issues.map(({ rowNumber, issue, rowFailed }) => ({
        businessId,
        importId: input.importId,
        rowNumber,
        column: issue.column?.slice(0, 200) ?? null,
        value: issue.value?.slice(0, 200) ?? null,
        code: issue.code,
        rowFailed,
      })),
    });
  }
  counts.notes = issues.filter((i) => !i.rowFailed).length;

  // The resume point and counts, only if nobody wrote this batch already.
  const saved = await tx.contactImport.updateMany({
    where: { id: input.importId, status: 'importing', processedRows: input.start },
    data: {
      processedRows: input.start + input.records.length,
      createdCount: { increment: counts.created },
      updatedCount: { increment: counts.updated },
      skippedCount: { increment: counts.skipped },
      duplicateCount: { increment: counts.duplicates },
      failedCount: { increment: counts.failed },
      noteCount: { increment: counts.notes },
      ...(importTagId === undefined ? {} : { importTagId }),
    },
  });
  if (saved.count === 0)
    throw new BatchAlreadyWrittenError('The resume point moved; batch skipped.');
  return counts;
}
