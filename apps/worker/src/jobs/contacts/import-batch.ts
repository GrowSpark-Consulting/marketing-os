/**
 * Writes one batch of an import (Week 2 plan day 12; D19, D24), inside one serializable transaction
 * together with the import's resume point and counts, so a retried job never imports a row twice:
 * the update of `processed_rows` only matches when it still equals the batch start.
 *
 * Uses the contacts service of @marketing-os/core (tags, duplicate flags, actor) with batched reads:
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
import { randomUUIDv7 } from 'node:crypto';
import { CONSENT_BASIS_OPTIONS, type ContactImportMatchRule } from '@marketing-os/contracts';
import {
  ACTIVE,
  actorNow,
  flagDuplicates,
  getContext,
  latestConsentsOf,
  resolveTags,
  storedValues,
  type EventData,
} from '@marketing-os/core';
import { runSerializable, type Contact, type TenantTransaction } from '@marketing-os/db';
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

interface Target {
  /** The contact row as it will be after this batch. */
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  customFields: Record<string, string | number>;
  isNew: boolean;
  /** Created by this import (this batch or an earlier one): merged into, whatever the rule. */
  ours: boolean;
  tags: Set<string>;
  filled: Set<string>;
  record: ImportRecord | null;
  leadStatus: ImportRecord['leadStatus'];
  customerValueMinor: number | null;
  /** Needs flagDuplicates after the writes. */
  flag: boolean;
  touched: boolean;
}

const consentWording = (basis: { basis: string; note: string | null }) => {
  const label = CONSENT_BASIS_OPTIONS.find((option) => option.value === basis.basis)?.label ?? '';
  return `${label}. ${basis.note ?? ''}`.trim().slice(0, 1000);
};

function fill(target: Target, record: ImportRecord, issues: RowIssue[]): void {
  for (const key of ['name', 'city', 'phone', 'email'] as const) {
    const value = record[key];
    if (value === null) continue;
    if (target[key] === null) {
      target[key] = value;
      target.filled.add(key);
      if (key === 'phone' || key === 'email') target.flag = true;
    } else if (target[key] !== value && (key === 'phone' || key === 'email')) {
      issues.push({ column: key === 'phone' ? 'Phone' : 'Email', value, code: 'kept_existing' });
    }
  }
  for (const [id, value] of Object.entries(record.custom)) {
    if (target.customFields[id] === undefined) {
      target.customFields[id] = value;
      target.filled.add(id);
    }
  }
  for (const tag of record.tags) target.tags.add(tag);
  target.touched = true;
}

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
  const actor = actorNow();
  const issues: { rowNumber: number; issue: RowIssue; rowFailed: boolean }[] = [];
  const ok = input.records.filter((record) => !record.failed);

  // Existing active contacts sharing a phone or email with this batch.
  const phones = [...new Set(ok.flatMap((r) => (r.phone === null ? [] : [r.phone])))];
  const emails = [...new Set(ok.flatMap((r) => (r.email === null ? [] : [r.email])))];
  const existing: Contact[] =
    phones.length + emails.length === 0
      ? []
      : await tx.contact.findMany({
          where: {
            ...ACTIVE,
            OR: [
              ...(phones.length === 0 ? [] : [{ phone: { in: phones } }]),
              ...(emails.length === 0 ? [] : [{ email: { in: emails } }]),
            ],
          },
          orderBy: { id: 'asc' },
        });
  const oursRows =
    existing.length === 0
      ? []
      : await tx.contactEvent.findMany({
          where: {
            contactId: { in: existing.map((c) => c.id) },
            type: 'contact.created',
            data: { path: ['importId'], equals: input.importId },
          },
          select: { contactId: true },
        });
  const ours = new Set(oursRows.map((row) => row.contactId));

  const byPhone = new Map<string, Target>();
  const byEmail = new Map<string, Target>();
  const targets: Target[] = [];
  const register = (target: Target) => {
    if (target.phone !== null && !byPhone.has(target.phone)) byPhone.set(target.phone, target);
    if (target.email !== null && !byEmail.has(target.email)) byEmail.set(target.email, target);
  };
  for (const contact of existing) {
    const target: Target = {
      id: contact.id,
      name: contact.name,
      phone: contact.phone,
      email: contact.email,
      city: contact.city,
      customFields: storedValues(contact),
      isNew: false,
      ours: ours.has(contact.id),
      tags: new Set(),
      filled: new Set(),
      record: null,
      leadStatus: contact.leadStatus,
      customerValueMinor: null,
      flag: false,
      touched: false,
    };
    targets.push(target);
    register(target);
  }
  const explicitPairs: { a: string; b: string; email: string }[] = [];

  const create = (record: ImportRecord, flag: boolean): Target => {
    const target: Target = {
      id: randomUUIDv7(),
      name: record.name,
      phone: record.phone,
      email: record.email,
      city: record.city,
      customFields: { ...record.custom },
      isNew: true,
      ours: true,
      tags: new Set(record.tags),
      filled: new Set(),
      record,
      leadStatus: record.leadStatus,
      customerValueMinor: record.customerValueMinor,
      flag,
      touched: true,
    };
    targets.push(target);
    register(target);
    counts.created += 1;
    return target;
  };

  for (const record of input.records) {
    const rowIssues = [...record.issues];
    if (record.failed) {
      counts.failed += 1;
      for (const issue of rowIssues)
        issues.push({ rowNumber: record.rowNumber, issue, rowFailed: true });
      continue;
    }
    const phoneMatch = record.phone === null ? undefined : byPhone.get(record.phone);
    const emailMatch = record.email === null ? undefined : byEmail.get(record.email);
    const match = phoneMatch ?? emailMatch;
    if (match === undefined) {
      create(record, false);
    } else if (match.ours) {
      fill(match, record, rowIssues);
    } else if (input.matchRule === 'skip') {
      counts.skipped += 1;
    } else if (input.matchRule === 'create_duplicate') {
      create(record, true);
      counts.duplicates += 1;
    } else {
      const wasTouched = match.touched;
      const emailBefore = match.email;
      fill(match, record, rowIssues);
      if (!wasTouched) counts.updated += 1;
      if (emailMatch !== undefined && emailMatch !== match && record.email !== null) {
        // Phone matches one contact, email another: flag the pair for review (never merged).
        if (emailBefore === null) match.flag = true;
        else explicitPairs.push({ a: match.id, b: emailMatch.id, email: record.email });
        counts.duplicates += 1;
      }
    }
    for (const issue of rowIssues)
      issues.push({ rowNumber: record.rowNumber, issue, rowFailed: false });
  }

  // ---- Writes -------------------------------------------------------------------------------------
  const created = targets.filter((t) => t.isNew);
  const updated = targets.filter((t) => !t.isNew && t.touched);

  if (created.length > 0) {
    await tx.contact.createMany({
      data: created.map((t) => ({
        id: t.id,
        businessId,
        name: t.name,
        phone: t.phone,
        email: t.email,
        city: t.city,
        source: 'import' as const,
        leadStatus: t.leadStatus ?? 'new',
        ...(t.leadStatus === 'customer'
          ? {
              customerValueMinor: BigInt(t.customerValueMinor ?? 0),
              customerValueCurrency: input.currency,
              customerSince: input.now,
            }
          : {}),
        customFields: t.customFields,
        createdByType: actor.type,
        createdByUserId: actor.userId,
      })),
    });
  }
  for (const t of updated) {
    if (t.filled.size === 0) continue;
    await tx.contact.update({
      where: { id: t.id },
      data: {
        ...(t.filled.has('name') ? { name: t.name } : {}),
        ...(t.filled.has('phone') ? { phone: t.phone } : {}),
        ...(t.filled.has('email') ? { email: t.email } : {}),
        ...(t.filled.has('city') ? { city: t.city } : {}),
        customFields: t.customFields,
      },
    });
  }

  // Tags: the row's tags and the import tag, on every new or touched contact.
  const touched = [...created, ...updated];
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
    ].map((id) => ({ businessId, contactId: t.id, tagId: id })),
  );
  if (links.length > 0) await tx.contactTagLink.createMany({ data: links, skipDuplicates: true });

  // Timeline (values live here; the activity log gets counts only).
  const event = (contactId: string, type: string, data: EventData) => ({
    businessId,
    contactId,
    type,
    actorType: actor.type,
    actorUserId: actor.userId,
    reason: null,
    data,
    occurredAt: input.now,
  });
  const events = [
    ...created.flatMap((t) => [
      event(t.id, 'contact.created', { source: 'import', importId: input.importId }),
      event(t.id, 'contact.imported', {
        importId: input.importId,
        fileName: input.fileName,
        tags: [...t.tags, input.importTagName],
      }),
    ]),
    ...updated.map((t) =>
      event(t.id, 'contact.imported', {
        importId: input.importId,
        fileName: input.fileName,
        filled: [...t.filled],
        tags: [...t.tags, input.importTagName],
      }),
    ),
  ];
  if (events.length > 0) await tx.contactEvent.createMany({ data: events });

  // Consent: granted on channels the user confirmed, only where there is no record yet.
  const channels = (['whatsapp', 'email'] as const).filter(
    (c) => input.consent[c].basis === 'consented',
  );
  if (channels.length > 0 && touched.length > 0) {
    const latest = await latestConsentsOf(
      tx,
      updated.map((t) => t.id),
    );
    const consents = touched.flatMap((t) =>
      channels.flatMap((channel) => {
        const address = channel === 'whatsapp' ? t.phone : t.email;
        if (address === null) return [];
        if (!t.isNew && latest.get(t.id)?.[channel] !== null) return [];
        return [
          {
            businessId,
            contactId: t.id,
            channel,
            status: 'granted' as const,
            source: 'import' as const,
            wording: consentWording(input.consent[channel]),
            ipAddress: null,
            recordedAt: input.now,
            recordedByType: actor.type,
            recordedByUserId: actor.userId,
          },
        ];
      }),
    );
    if (consents.length > 0) {
      await tx.contactConsent.createMany({ data: consents });
      await tx.contactEvent.createMany({
        data: consents.map((c) =>
          event(c.contactId, 'consent.recorded', {
            channel: c.channel,
            status: 'granted',
            source: 'import',
          }),
        ),
      });
    }
  }

  // Duplicate flags with the Day 11 rules.
  for (const t of targets) {
    if (t.flag) await flagDuplicates(tx, { id: t.id, phone: t.phone, email: t.email });
  }
  for (const pair of explicitPairs) {
    const [a, b] = pair.a < pair.b ? [pair.a, pair.b] : [pair.b, pair.a];
    const existingPair = await tx.contactDuplicate.findFirst({
      where: { contactAId: a, contactBId: b },
    });
    if (existingPair !== null) continue;
    const flag = await tx.contactDuplicate.create({
      data: {
        businessId,
        contactAId: a,
        contactBId: b,
        matchedPhone: null,
        matchedEmail: pair.email,
      },
    });
    await tx.contactEvent.createMany({
      data: [
        event(a, 'duplicate.flagged', {
          duplicateId: flag.id,
          otherContactId: b,
          matchedOn: ['email'],
        }),
        event(b, 'duplicate.flagged', {
          duplicateId: flag.id,
          otherContactId: a,
          matchedOn: ['email'],
        }),
      ],
    });
  }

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
