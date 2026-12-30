/**
 * The contact import pipeline (Week 2 plan day 12; D24): `contacts.import_preview` → (start) →
 * `contacts.import_run` → error report, and the clean-up. Real PostgreSQL and object storage (MinIO:
 * `pnpm infra:up`, `pnpm storage:setup`; CI runs both). AI through the fake provider.
 */
import { randomUUIDv7 } from 'node:crypto';
import type { ContactImportMatchRule, ImportFieldId } from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import { createTemporaryDatabase } from '@marketing-os/db/testing';
import { createS3Storage, storageConfigFromEnv, type Storage } from '@marketing-os/storage';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../../test/brain-harness.js';
import { xlsxFile } from '../../test/files.js';
import {
  contactImportCleanupHandler,
  contactImportPreviewHandler,
  contactImportRunHandler,
} from './import.js';

// 50,000 contacts per run would stay in the shared local database for good.
const temporary = await createTemporaryDatabase(process.env.DATABASE_URL, 'import');
const { database, provider, ai, createBusiness, as, run, base } = createBrainHarness(
  'import',
  temporary.connectionString,
);

const config = storageConfigFromEnv(process.env);
if (config === undefined) {
  throw new Error(
    'STORAGE_ENDPOINT is not set. Start Docker (pnpm infra:up) and copy .env.example.',
  );
}
const storage: Storage = createS3Storage({ config });
const previewHandler = contactImportPreviewHandler({ storage, ai });
const runHandler = contactImportRunHandler({ storage, ai });

afterEach(() => {
  provider.reset();
});
afterAll(async () => {
  await database.close();
  await temporary.drop();
}, 180_000);

const CSV = 'text/csv';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const utf8 = (text: string) => new TextEncoder().encode(text);

async function importWithFile(
  business: TestBusiness,
  bytes: Uint8Array,
  contentType = CSV,
  aiMappingAllowed = false,
) {
  const id = randomUUIDv7();
  return as(business, async () => {
    const key = await storage.write(
      {
        area: 'imports',
        objectId: id,
        name: contentType === XLSX ? 'original.xlsx' : 'original.csv',
        contentType,
      },
      bytes,
    );
    return getContext().db.contactImport.create({
      data: {
        id,
        businessId: business.businessId,
        fileName: 'Leads Dec.csv',
        contentType,
        sizeBytes: bytes.length,
        storageKey: key,
        status: 'reading',
        aiMappingAllowed,
        createdByUserId: business.userId,
      },
    });
  });
}

const NO_CONSENT = {
  whatsapp: { basis: 'unknown', note: null },
  email: { basis: 'not_consented', note: null },
};
const WHATSAPP_CONSENT = {
  whatsapp: { basis: 'consented', note: 'Ticked the WhatsApp box on our enquiry form, 2026' },
  email: { basis: 'unknown', note: null },
};

/** What the start route does: mapping, consent, rule, tag, status importing. */
async function start(
  business: TestBusiness,
  importId: string,
  mapping: { column: number; field: ImportFieldId | null }[],
  options: { matchRule?: ContactImportMatchRule; consent?: object } = {},
) {
  await as(business, () =>
    getContext().db.contactImport.update({
      where: { id: importId },
      data: {
        status: 'importing',
        mapping,
        consent: (options.consent ?? NO_CONSENT) as never,
        matchRule: options.matchRule ?? 'fill_empty',
        importTagName: 'Import 23 Dec 2026',
        startedAt: new Date(),
      },
    }),
  );
}

async function preview(business: TestBusiness, importId: string) {
  await run(previewHandler, { ...base(business), importId });
  return as(business, () =>
    getContext().db.contactImport.findFirstOrThrow({ where: { id: importId } }),
  );
}

async function contacts(business: TestBusiness) {
  return as(business, () =>
    getContext().db.contact.findMany({
      orderBy: { id: 'asc' },
      include: { tagLinks: { include: { tag: true } }, consents: true, events: true },
    }),
  );
}

async function addContact(
  business: TestBusiness,
  data: { name?: string; phone?: string; email?: string; city?: string },
) {
  return as(business, () =>
    getContext().db.contact.create({
      data: {
        businessId: business.businessId,
        name: data.name ?? null,
        phone: data.phone ?? null,
        email: data.email ?? null,
        city: data.city ?? null,
        source: 'manual',
        createdByType: 'user',
        createdByUserId: business.userId,
      },
    }),
  );
}

const PHONE_NAME_EMAIL: { column: number; field: ImportFieldId | null }[] = [
  { column: 0, field: 'name' },
  { column: 1, field: 'phone' },
  { column: 2, field: 'email' },
  { column: 3, field: 'city' },
];

describe('preview', () => {
  it('finds the header, keeps 20 rows, and suggests by rules then AI for the rest', async () => {
    const business = await createBusiness('preview');
    const rows = Array.from(
      { length: 30 },
      (_, i) => `Person ${String(i)},98400${String(10000 + i)},p${String(i)}@x.in,Gold`,
    );
    const row = await importWithFile(
      business,
      utf8(`Leads exported 23 Dec\r\nNaam,Mobile No,E-mail,Membership\r\n${rows.join('\r\n')}\r\n`),
      CSV,
      true,
    );
    provider.answerJson({
      mappings: [
        { column: 3, field: 'tags', confidence: 'medium', reason: 'Looks like a group label' },
      ],
    });
    const done = await preview(business, row.id);
    expect(done.status).toBe('preview_ready');
    expect(done.totalRows).toBe(30);
    expect(done.headerRowIndex).toBe(1);
    const stored = done.preview as {
      rows: string[][];
      suggestedMapping: { field: string | null; source: string }[];
    };
    expect(stored.rows).toHaveLength(20);
    expect(stored.suggestedMapping.map((s) => [s.field, s.source])).toEqual([
      ['name', 'header'],
      ['phone', 'header'],
      ['email', 'header'],
      ['tags', 'ai'],
    ]);
    // The AI saw the headers and at most 5 sample rows, never the file.
    const call = provider.calls.at(-1);
    expect(call?.input?.match(/Gold/g)).toHaveLength(5);
    expect(call?.input).not.toContain('Person 6');
  });

  it('keeps the rules when the AI fails, and never calls it when not admitted', async () => {
    const business = await createBusiness('noai');
    const csv = utf8('Name,Phone,Remarks\r\nAsha,9840011111,call\r\n');
    provider.failWith('unavailable');
    const failing = await preview(business, (await importWithFile(business, csv, CSV, true)).id);
    expect(failing.status).toBe('preview_ready');
    provider.reset();
    const before = provider.calls.length;
    const notAllowed = await preview(
      business,
      (await importWithFile(business, csv, CSV, false)).id,
    );
    expect(notAllowed.status).toBe('preview_ready');
    expect(provider.calls.length).toBe(before);
  });

  it('fails a file with no header row, or a fake type, with its reason', async () => {
    const business = await createBusiness('badfile');
    const noHeader = await preview(
      business,
      (await importWithFile(business, utf8('9840011111,a@x.in\r\n9840022222,b@x.in\r\n'))).id,
    );
    expect([noHeader.status, noHeader.failureReason]).toEqual(['failed', 'no_header_row']);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const fake = await preview(business, (await importWithFile(business, png)).id);
    expect([fake.status, fake.failureReason]).toEqual(['failed', 'wrong_type']);
  });

  it('reads an xlsx fixture', async () => {
    const business = await createBusiness('xlsx');
    const row = await importWithFile(
      business,
      xlsxFile([
        ['Name', 'Mobile', 'Email', 'City'],
        ['Kavya', 919840011111, 'kavya@x.in', 'Coimbatore'],
      ]),
      XLSX,
    );
    expect((await preview(business, row.id)).status).toBe('preview_ready');
    await start(business, row.id, PHONE_NAME_EMAIL);
    await run(runHandler, { ...base(business), importId: row.id });
    const [contact] = await contacts(business);
    expect(contact).toMatchObject({
      name: 'Kavya',
      phone: '+919840011111',
      email: 'kavya@x.in',
      source: 'import',
    });
  });
});

describe('import run', () => {
  it('imports, tags, records consent with source import, writes the error report, and emits no lead events', async () => {
    const business = await createBusiness('run');
    const csv = utf8(
      [
        'Name,Phone,Email,City',
        'Asha,98400 11111 / 98400 99999,asha@x.in,Chennai',
        'Ravi,,ravi@x.in,=HYPERLINK("http://evil")',
        'Nobody,12,not-an-email,Pune',
        'Asha again,9840011111,,Madurai',
      ].join('\r\n'),
    );
    const row = await importWithFile(business, csv);
    await preview(business, row.id);
    await start(business, row.id, PHONE_NAME_EMAIL, { consent: WHATSAPP_CONSENT });
    const result = await run(runHandler, { ...base(business), importId: row.id });
    expect(result).toEqual({ outcome: 'completed', processedRows: 4 });

    const done = await as(business, () =>
      getContext().db.contactImport.findFirstOrThrow({ where: { id: row.id } }),
    );
    expect(done).toMatchObject({
      status: 'completed',
      createdCount: 2,
      updatedCount: 0,
      failedCount: 1,
      processedRows: 4,
    });
    // The error report lands in files-temp under the `import-reports/` lifecycle prefix.
    expect(done.errorReportKey).toBe(
      `import-reports/businesses/${business.businessId}/${row.id}/errors.csv`,
    );
    expect((done.preview as { rows: unknown[] }).rows).toEqual([]);

    const list = await contacts(business);
    expect(list).toHaveLength(2);
    const asha = list.find((c) => c.phone === '+919840011111');
    // A repeated row of the same file is merged into the first (empty fields only).
    expect(asha).toMatchObject({ name: 'Asha', city: 'Chennai', source: 'import' });
    expect(asha?.tagLinks.map((l) => l.tag.name)).toEqual(['Import 23 Dec 2026']);
    expect(asha?.consents.map((c) => [c.channel, c.status, c.source])).toEqual([
      ['whatsapp', 'granted', 'import'],
    ]);
    // The approved statement (D19) with the business's name, then what the person wrote.
    const { name } = await as(business, () =>
      getContext().db.business.findFirstOrThrow({ select: { name: true } }),
    );
    expect(asha?.consents[0]?.wording).toBe(
      `I confirm these contacts agreed to receive WhatsApp messages from ${name}, and I can provide proof on request. ` +
        'Ticked the WhatsApp box on our enquiry form, 2026',
    );
    expect(asha?.events.map((e) => e.type).sort()).toEqual([
      'consent.recorded',
      'contact.created',
      'contact.imported',
    ]);
    const ravi = list.find((c) => c.email === 'ravi@x.in');
    expect(ravi?.consents).toEqual([]); // no phone: no WhatsApp consent

    // Imports are not leads: nothing but the scheduled file clean-up was queued.
    const outbox = await as(business, () =>
      getContext().db.outboxEvent.findMany({ where: { createdAt: { gte: row.createdAt } } }),
    );
    expect(
      outbox.map((e) => e.jobName).filter((n) => !n.startsWith('contacts.import_cleanup')),
    ).toEqual([]);
    const activity = await as(business, () =>
      getContext().db.activityLog.findMany({ where: { entityId: row.id } }),
    );
    const completed = activity.find((a) => a.action === 'contacts.import_completed');
    expect(completed?.metadata).toMatchObject({ created: 2, failed: 1 });
    expect(JSON.stringify(completed?.metadata)).not.toContain('Leads Dec');

    // The error report: row, column, value, reason; values neutralised; lines gone from the database.
    const report = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
      await as(business, () => storage.read(done.errorReportKey as never)),
    );
    expect(report.startsWith('\uFEFFRow,Column,Value,Reason\r\n')).toBe(true);
    expect(report).toContain('2,Phone,98400 11111 / 98400 99999,More than one phone number');
    expect(report).toContain('4,Phone,12,Not a valid phone number');
    expect(report).toContain('4,,,No valid phone number or email: row not imported');
    const issues = await as(business, () =>
      getContext().db.contactImportIssue.count({ where: { importId: row.id } }),
    );
    expect(issues).toBe(0);
  });

  it.each([
    ['fill_empty', { updated: 1, skipped: 0, created: 0 }],
    ['skip', { updated: 0, skipped: 1, created: 0 }],
    ['create_duplicate', { updated: 0, skipped: 0, created: 1 }],
  ] as const)('match rule %s', async (rule, expected) => {
    const business = await createBusiness(`rule-${rule}`);
    const existing = await addContact(business, { name: 'Original Name', phone: '+919840011111' });
    await as(business, () =>
      getContext().db.contactConsent.create({
        data: {
          businessId: business.businessId,
          contactId: existing.id,
          channel: 'whatsapp',
          status: 'withdrawn',
          source: 'manual',
          wording: 'Asked us to stop',
          recordedByType: 'user',
          recordedByUserId: business.userId,
        },
      }),
    );
    const row = await importWithFile(
      business,
      utf8('Name,Phone,Email,City\r\nNew Name,98400 11111,new@x.in,Chennai\r\n'),
    );
    await preview(business, row.id);
    await start(business, row.id, PHONE_NAME_EMAIL, { matchRule: rule, consent: WHATSAPP_CONSENT });
    await run(runHandler, { ...base(business), importId: row.id });
    const done = await as(business, () =>
      getContext().db.contactImport.findFirstOrThrow({ where: { id: row.id } }),
    );
    expect({
      updated: done.updatedCount,
      skipped: done.skippedCount,
      created: done.createdCount,
    }).toEqual(expected);
    const list = await contacts(business);
    const original = list.find((c) => c.id === existing.id);
    // Never overwritten, never merged, and a withdrawal is never replaced by the import.
    expect(original?.name).toBe('Original Name');
    expect(original?.consents.map((c) => c.status)).toEqual(['withdrawn']);
    if (rule === 'fill_empty') {
      expect(original).toMatchObject({ email: 'new@x.in', city: 'Chennai' });
      expect(original?.tagLinks.map((l) => l.tag.name)).toEqual(['Import 23 Dec 2026']);
    } else {
      expect(original).toMatchObject({ email: null, city: null });
    }
    if (rule === 'create_duplicate') {
      expect(list).toHaveLength(2);
      const flags = await as(business, () => getContext().db.contactDuplicate.findMany());
      expect(flags).toHaveLength(1);
      expect(done.duplicateCount).toBe(1);
    } else {
      expect(list).toHaveLength(1);
    }
  });

  it('resumes after a crash mid-import without importing a row twice', async () => {
    const business = await createBusiness('resume');
    const lines = Array.from({ length: 7 }, (_, i) => `P${String(i)},98400${String(20000 + i)}`);
    const row = await importWithFile(business, utf8(`Name,Phone\r\n${lines.join('\r\n')}\r\n`));
    await preview(business, row.id);
    await start(business, row.id, [
      { column: 0, field: 'name' },
      { column: 1, field: 'phone' },
    ]);
    const crashing = contactImportRunHandler({
      storage,
      ai,
      batchSize: 3,
      afterBatch: (processed) => {
        if (processed === 3) throw new Error('worker killed');
      },
    });
    await expect(run(crashing, { ...base(business), importId: row.id })).rejects.toThrow();
    expect(await as(business, () => getContext().db.contact.count())).toBe(3);
    const retry = contactImportRunHandler({ storage, ai, batchSize: 3 });
    await run(retry, { ...base(business), importId: row.id }, { attemptsMade: 1, maxAttempts: 5 });
    const list = await contacts(business);
    expect(list).toHaveLength(7);
    expect(new Set(list.map((c) => c.phone)).size).toBe(7);
    const done = await as(business, () =>
      getContext().db.contactImport.findFirstOrThrow({ where: { id: row.id } }),
    );
    expect(done).toMatchObject({ status: 'completed', createdCount: 7, processedRows: 7 });
  });

  it('stops after the current batch when cancelled', async () => {
    const business = await createBusiness('cancel');
    const lines = Array.from({ length: 6 }, (_, i) => `P${String(i)},98400${String(30000 + i)}`);
    const row = await importWithFile(business, utf8(`Name,Phone\r\n${lines.join('\r\n')}\r\n`));
    await preview(business, row.id);
    await start(business, row.id, [
      { column: 0, field: 'name' },
      { column: 1, field: 'phone' },
    ]);
    const cancelling = contactImportRunHandler({
      storage,
      ai,
      batchSize: 2,
      afterBatch: async () => {
        await as(business, () =>
          getContext().db.contactImport.update({
            where: { id: row.id },
            data: { cancelRequestedAt: new Date() },
          }),
        );
      },
    });
    const result = await run(cancelling, { ...base(business), importId: row.id });
    expect(result).toEqual({ outcome: 'cancelled', processedRows: 2 });
    expect(await as(business, () => getContext().db.contact.count())).toBe(2);
  });

  it('imports 50,000 rows within the time budget', { timeout: 420_000 }, async () => {
    const business = await createBusiness('big');
    const lines = Array.from(
      { length: 50_000 },
      (_, i) =>
        `Person ${String(i)},9${String(800_000_000 + i)},person${String(i)}@example.in,Chennai`,
    );
    const row = await importWithFile(
      business,
      utf8(`Name,Phone,Email,City\r\n${lines.join('\r\n')}\r\n`),
    );
    const started = Date.now();
    await preview(business, row.id);
    await start(business, row.id, PHONE_NAME_EMAIL);
    // Tried again after an outage, as the worker does: the import goes on where it stopped (its counts are checked
    // below). The disk of a busy machine can stall for half a minute.
    for (let attemptsMade = 0; ; attemptsMade += 1) {
      try {
        await run(
          runHandler,
          { ...base(business), importId: row.id },
          { attemptsMade, maxAttempts: 5 },
        );
        break;
      } catch (error) {
        if ((error as Error).message !== 'SERVICE_UNAVAILABLE' || attemptsMade === 3) throw error;
      }
    }
    const seconds = (Date.now() - started) / 1000;
    // eslint-disable-next-line no-console -- the measured time, for docs/ops/performance.md
    console.info(`import of 50,000 rows: ${seconds.toFixed(0)} s`);
    const done = await as(business, () =>
      getContext().db.contactImport.findFirstOrThrow({ where: { id: row.id } }),
    );
    expect(done).toMatchObject({ status: 'completed', createdCount: 50_000, failedCount: 0 });
    // Budget: 4 minutes (about 80 s on a developer laptop with Docker).
    expect(seconds).toBeLessThan(240);
  });
});

describe('clean-up', () => {
  it('fails an upload never completed and deletes its file', async () => {
    const business = await createBusiness('cleanup');
    const row = await importWithFile(business, utf8('Phone\r\n9840011111\r\n'));
    await as(business, () =>
      getContext().db.contactImport.update({
        where: { id: row.id },
        data: { status: 'uploading' },
      }),
    );
    const cleanup = contactImportCleanupHandler({ storage });
    expect(await run(cleanup, { ...base(business), importId: row.id, stage: 'upload' })).toEqual({
      outcome: 'expired',
    });
    await expect(as(business, () => storage.read(row.storageKey as never))).rejects.toThrow();
  });
});
