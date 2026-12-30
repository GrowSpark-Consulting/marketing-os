/**
 * Mock handlers for contact import and export (contracts shared/contact-imports.ts; D19, D20), the
 * `contact-imports` group. Imported contacts land in the `contacts` group's data.
 *
 * Mock-only choices (the real job reads the file; these stand in for it):
 * - The preview is canned: six rows with Name, Mobile no., Email ID, Area, Labels and Notes columns.
 *   The third row has the phone of the business's first contact (so it updates that contact), the
 *   fifth has neither phone nor email (it fails), the sixth repeats the first (merged into it).
 * - The real type is checked from the first bytes (CSV must be text, XLSX a zip). A file name
 *   containing `empty` fails with `empty_file`, `huge` with `too_many_rows`.
 * - Time moves on each GET: `reading` → `preview_ready`, `importing` → `completed`; an export goes
 *   `queued` → `completed`.
 * - Downloads (error report, export file) are served from `{API}/__mock-downloads/{id}`.
 */
import {
  CONSENT_CHANNELS,
  CONTACT_EXPORT_COLUMNS,
  SIGNED_LINK_TTL_SECONDS,
  contactExportListSchema,
  contactExportSchema,
  contactFiltersSchema,
  contactImportListSchema,
  contactImportSchema,
  createContactImportRequestSchema,
  createContactImportResponseSchema,
  importConsentStatement,
  neutraliseCsvCell,
  signedDownloadSchema,
  startContactImportRequestSchema,
  type ContactExport,
  type ContactFilters,
  type ContactImport,
  type ImportFieldId,
  type ImportPreview,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, idempotent, requireBusiness, requirePermission } from './accounts';
import { actorFor, type MockActor } from './brain-state';
import { matchesFilters, tagIdsFor } from './contacts';
import {
  activeFields,
  addTimelineEvent,
  flagDuplicates,
  getMockContactsData,
  normaliseMockPhone,
  type MockContactRecord,
  type MockContactsData,
} from './contacts-state';
import { getMockDb, saveMockDb, uuidv7, type MockBusiness, type MockDb } from './db';
import { conflict, handle, MockApiError, notFound, ok, parseInput, readBody } from './respond';
import {
  createMockUpload,
  deleteMockObject,
  sniffMockType,
  storageHandlers,
  uploadedMockObject,
} from './storage';

const CONTACTS = `${API_BASE_URL}/api/v1/businesses/:businessId/contacts`;
const DOWNLOADS = `${API_BASE_URL}/__mock-downloads`;
const UPLOAD_LIFETIME_MS = 60 * 60 * 1000;
const EXPORT_FILE_LIFETIME_MS = 24 * 60 * 60 * 1000;
const iso = () => new Date().toISOString();

type MockImport = ContactImport & {
  businessId: string;
  objectId: string;
  contentType: string;
  /** Row number (1 = first data row) → reason, for the error report. */
  errors: { row: number; reason: string }[];
  startedBy: MockActor | null;
};
type MockExport = ContactExport & {
  businessId: string;
  filters: ContactFilters;
  csv: string | null;
};
type MockDownload = {
  id: string;
  businessId: string;
  fileName: string;
  content: string;
  expiresAt: string;
};
type MockDbWithImports = MockDb & {
  contactImports?: MockImport[];
  contactExports?: MockExport[];
  downloads?: MockDownload[];
};

function store(db: MockDb) {
  const withImports = db as MockDbWithImports;
  withImports.contactImports ??= [];
  withImports.contactExports ??= [];
  withImports.downloads ??= [];
  return {
    imports: withImports.contactImports,
    exports: withImports.contactExports,
    downloads: withImports.downloads,
  };
}

function context(request: Request, businessId: string) {
  const db = getMockDb();
  const auth = authenticate(request, db);
  const { business, role } = requireBusiness(db, auth, businessId);
  return { db, auth, business, role };
}

function toImport(record: MockImport): ContactImport {
  const {
    businessId: _b,
    objectId: _o,
    contentType: _c,
    errors: _e,
    startedBy: _s,
    ...value
  } = record;
  return contactImportSchema.parse(value);
}

function toExport(record: MockExport): ContactExport {
  const { businessId: _b, filters: _f, csv: _c, ...value } = record;
  return contactExportSchema.parse(value);
}

function offerDownload(db: MockDb, businessId: string, fileName: string, content: string) {
  const download: MockDownload = {
    id: uuidv7(),
    businessId,
    fileName,
    content,
    expiresAt: new Date(Date.now() + SIGNED_LINK_TTL_SECONDS * 1000).toISOString(),
  };
  store(db).downloads.push(download);
  return signedDownloadSchema.parse({
    url: `${DOWNLOADS}/${download.id}`,
    fileName,
    expiresAt: download.expiresAt,
  });
}

function csvOf(rows: readonly (readonly string[])[]): string {
  const cell = (value: string) => {
    const safe = neutraliseCsvCell(value);
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  // UTF-8 with BOM, as the contract's export file.
  return `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

// ---- Import --------------------------------------------------------------------------------------------

const EXPECTED_SNIFF: Record<string, ReturnType<typeof sniffMockType>> = {
  'text/csv': 'text',
  'application/vnd.ms-excel': 'text',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'zip',
};

const COLUMNS = ['Full name', 'Mobile no.', 'Email ID', 'Area', 'Labels', 'Notes'];
const SUGGESTED: (ImportFieldId | null)[] = ['name', 'phone', 'email', 'city', 'tags', null];

/** The canned rows (see the header); the third uses an existing contact's phone. */
function cannedRows(data: MockContactsData, businessId: string): string[][] {
  const existing = data.contacts.find(
    (c) => c.businessId === businessId && c.deletedAt === null && c.phone !== null,
  );
  return [
    ['Rahul Verma', '98400 12345', 'rahul.verma@example.in', 'Chennai', 'Braces', 'Called in May'],
    ['Sneha Iyer', '098400 23456', '', 'Chennai', 'Braces, VIP', ''],
    ['', existing?.phone ?? '98400 34567', '', 'Chennai', 'Imported', 'Existing patient'],
    ['Vikram Rao', '', 'Vikram.Rao@Example.in', 'Bengaluru', '', ''],
    ['Walk-in visitor', 'not given', 'none', '', '', 'No contact details'],
    ['Rahul V', '+91 98400 12345', '', '', 'VIP', 'Same person as row 1'],
  ];
}

function previewFor(data: MockContactsData, business: MockBusiness): ImportPreview {
  const rows = cannedRows(data, business.id);
  const base: ImportPreview['fields'] = [
    { id: 'name', label: 'Name', identifies: false, note: null },
    { id: 'phone', label: 'Phone', identifies: true, note: null },
    { id: 'email', label: 'Email', identifies: true, note: null },
    { id: 'city', label: 'City', identifies: false, note: null },
    { id: 'tags', label: 'Tags', identifies: false, note: 'comma-separated' },
  ];
  const custom = activeFields(data, business.id).map((field) => ({
    id: `custom:${field.id}` as const,
    label: field.label,
    identifies: false,
    note: null,
  }));
  return {
    sheetName: null,
    columns: COLUMNS.map((header, index) => ({ index, header })),
    rows,
    totalRows: rows.length,
    fields: [...base, ...custom],
    suggestedMapping: SUGGESTED.map((field, column) => ({
      column,
      field,
      confidence: field === null ? null : field === 'tags' ? 'medium' : 'high',
      reason: field === null ? null : `The column is called “${COLUMNS[column] ?? ''}”`,
      source: field === null ? 'none' : 'header',
    })),
    headerRowNumber: 1,
    csv: { encoding: 'utf-8', delimiter: ',' },
  };
}

function findImport(db: MockDb, businessId: string, id: string): MockImport {
  const record = store(db).imports.find((i) => i.id === id && i.businessId === businessId);
  if (record === undefined) throw notFound('Import not found.');
  return record;
}

/** Moves time on: an abandoned upload expires, reading and importing finish. */
function advance(db: MockDb, record: MockImport, business: MockBusiness): void {
  if (
    record.status === 'uploading' &&
    Date.now() - Date.parse(record.createdAt) > UPLOAD_LIFETIME_MS
  ) {
    record.status = 'failed';
    record.failureReason = 'upload_expired';
    record.finishedAt = iso();
    deleteMockObject(db, record.objectId);
  } else if (record.status === 'reading') {
    record.status = 'preview_ready';
    record.preview = previewFor(getMockContactsData(db), business);
  } else if (record.status === 'importing') {
    runImport(db, record, business);
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The import job: matching, merging, consent and the counts (the contract's rules). */
function runImport(db: MockDb, record: MockImport, business: MockBusiness): void {
  const data = getMockContactsData(db);
  const preview = record.preview;
  const mapping = record.mapping;
  if (preview === null || mapping === null) return;
  const actor = record.startedBy ?? { type: 'system' as const, userId: null, name: null };
  const fieldOf = (row: readonly string[], field: ImportFieldId) => {
    const entry = mapping.find((m) => m.field === field);
    const value = entry === undefined ? '' : (row[entry.column] ?? '').trim();
    return value === '' ? null : value;
  };
  const counts = { created: 0, updated: 0, duplicates: 0, failed: 0, skipped: 0 };
  const rule = record.matchRule ?? 'fill_empty';
  const touched = new Set<string>();
  const now = iso();

  preview.rows.forEach((row, index) => {
    const phoneText = fieldOf(row, 'phone');
    const phone = phoneText === null ? null : normaliseMockPhone(phoneText);
    const emailText = fieldOf(row, 'email')?.toLowerCase() ?? null;
    const email = emailText !== null && EMAIL.test(emailText) ? emailText : null;
    if (phone === null && email === null) {
      counts.failed += 1;
      record.errors.push({ row: index + 1, reason: 'No valid phone number or email' });
      return;
    }
    const live = data.contacts.filter((c) => c.businessId === business.id && c.deletedAt === null);
    const byPhone = phone === null ? undefined : live.find((c) => c.phone === phone);
    const byEmail = email === null ? undefined : live.find((c) => c.email === email);
    const existing = byPhone ?? byEmail;
    // The rule is about contacts there before the import; rows of one file always merge.
    const known = existing !== undefined && !touched.has(existing.id);
    if (known && rule === 'skip') {
      counts.skipped += 1;
      return;
    }
    const match = known && rule === 'create_duplicate' ? undefined : existing;
    const tags = (fieldOf(row, 'tags') ?? '')
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag !== '')
      .concat(record.importTag ?? []);
    const fill: Partial<MockContactRecord> = {
      name: fieldOf(row, 'name'),
      phone,
      email,
      city: fieldOf(row, 'city'),
    };

    let contact: MockContactRecord;
    if (match) {
      contact = match;
      // Only empty fields are filled; nothing is overwritten.
      for (const key of ['name', 'phone', 'email', 'city'] as const) {
        if (contact[key] === null && fill[key] !== null && fill[key] !== undefined)
          contact[key] = fill[key];
      }
      contact.updatedAt = now;
      // A row of the same file merged into an earlier one is not counted again.
      if (!touched.has(contact.id)) counts.updated += 1;
    } else {
      contact = {
        id: uuidv7(),
        businessId: business.id,
        name: fill.name ?? null,
        phone,
        email,
        city: fill.city ?? null,
        source: 'import',
        leadStatus: 'new',
        customerValue: null,
        tagIds: [],
        customFields: {},
        consents: [],
        createdBy: actor,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      data.contacts.push(contact);
      counts.created += 1;
      if (known) {
        const before = data.duplicates.length;
        flagDuplicates(data, contact, actor);
        counts.duplicates += data.duplicates.length - before;
      }
    }
    for (const id of tagIdsFor(data, business.id, tags)) {
      if (!contact.tagIds.includes(id)) contact.tagIds.push(id);
    }
    for (const channel of CONSENT_CHANNELS) {
      const chosen = record.consent?.[channel];
      if (chosen?.basis !== 'consented') continue;
      contact.consents.push({
        id: uuidv7(),
        channel,
        status: 'granted',
        source: 'import',
        // As the API saves it: the approved statement, then the note.
        wording: `${importConsentStatement(channel, business.name)} ${chosen.note ?? ''}`.trim(),
        ipAddress: null,
        recordedAt: now,
        recordedBy: actor,
      });
    }
    if (!touched.has(contact.id)) {
      addTimelineEvent(data, contact, 'contact.imported', actor, {
        importId: record.id,
        fileName: record.fileName,
      });
    }
    touched.add(contact.id);
    // Phone matches one contact and email another: update the phone match and flag the pair.
    if (byPhone && byEmail && byPhone.id !== byEmail.id) {
      const before = data.duplicates.length;
      flagDuplicates(data, byEmail, actor);
      counts.duplicates += data.duplicates.length - before;
    }
  });

  record.status = 'completed';
  record.finishedAt = now;
  record.counts = { totalRows: preview.totalRows, processedRows: preview.totalRows, ...counts };
  record.hasErrorReport = counts.failed > 0;
}

// ---- Export --------------------------------------------------------------------------------------------

function exportCsv(db: MockDb, business: MockBusiness, filters: ContactFilters) {
  const data = getMockContactsData(db);
  const fields = activeFields(data, business.id);
  const rows = data.contacts
    .filter((c) => c.businessId === business.id && c.deletedAt === null)
    .filter((c) => matchesFilters(c, business, filters));
  const latest = (contact: MockContactRecord, channel: string) =>
    contact.consents.filter((c) => c.channel === channel).at(-1)?.status ?? '';
  const header = [...CONTACT_EXPORT_COLUMNS.map((c) => c.header), ...fields.map((f) => f.label)];
  const body = rows.map((c) => [
    c.name ?? '',
    c.phone ?? '',
    c.email ?? '',
    c.city ?? '',
    c.source,
    c.leadStatus,
    c.customerValue ? (c.customerValue.amountMinor / 100).toFixed(2) : '',
    c.customerValue?.currency ?? '',
    c.tagIds.map((id) => data.tags.find((t) => t.id === id)?.name ?? '').join(', '),
    latest(c, 'whatsapp'),
    latest(c, 'email'),
    c.createdAt,
    ...fields.map((f) => String(c.customFields[f.id] ?? '')),
  ]);
  return { csv: csvOf([header, ...body]), rowCount: rows.length };
}

function findExport(db: MockDb, businessId: string, id: string): MockExport {
  const record = store(db).exports.find((e) => e.id === id && e.businessId === businessId);
  if (record === undefined) throw notFound('Export not found.');
  return record;
}

// ---- Handlers ------------------------------------------------------------------------------------------

export const contactImportHandlers = [
  http.get(`${CONTACTS}/imports`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, business } = context(request, String(params.businessId));
      const url = new URL(request.url);
      const cursor = url.searchParams.get('cursor');
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '20') || 20, 1), 100);
      const all = store(db)
        .imports.filter((item) => item.businessId === business.id)
        .sort((a, b) => b.id.localeCompare(a.id));
      const filtered = cursor ? all.filter((item) => item.id < cursor) : all;
      const page = filtered.slice(0, limit);
      return ok(contactImportListSchema, {
        data: page.map((item) => ({ ...toImport(item), preview: null })),
        nextCursor: filtered.length > limit ? (page.at(-1)?.id ?? null) : null,
      });
    }),
  ),

  http.post(`${CONTACTS}/imports`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role } = context(request, String(params.businessId));
      requirePermission(role, 'drafts.write');
      const body = parseInput(createContactImportRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        const { objectId, upload } = createMockUpload(db, {
          businessId: business.id,
          contentType: body.contentType,
          sizeBytes: body.sizeBytes,
        });
        const record: MockImport = {
          id: uuidv7(),
          businessId: business.id,
          objectId,
          contentType: body.contentType,
          fileName: body.fileName,
          sizeBytes: body.sizeBytes,
          status: 'uploading',
          failureReason: null,
          preview: null,
          mapping: null,
          consent: null,
          counts: null,
          hasErrorReport: false,
          createdAt: iso(),
          finishedAt: null,
          errors: [],
          startedBy: null,
        };
        store(db).imports.push(record);
        saveMockDb();
        return ok(createContactImportResponseSchema, { import: toImport(record), upload }, 201);
      });
    }),
  ),

  http.post(`${CONTACTS}/imports/:importId/complete`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role } = context(request, String(params.businessId));
      const record = findImport(db, business.id, String(params.importId));
      requirePermission(role, 'drafts.write');
      return idempotent(request, auth, db, () => {
        if (record.status !== 'uploading') {
          throw conflict('invalid_state', 'This import is not waiting for its upload.');
        }
        const object = uploadedMockObject(db, business.id, record.objectId);
        const fail = (reason: NonNullable<ContactImport['failureReason']>) => {
          record.status = 'failed';
          record.failureReason = reason;
          record.finishedAt = iso();
        };
        const name = record.fileName.toLowerCase();
        if (object === undefined) fail('upload_missing');
        else if (sniffMockType(object) !== EXPECTED_SNIFF[record.contentType]) fail('wrong_type');
        else if (name.includes('empty')) fail('empty_file');
        else if (name.includes('huge')) fail('too_many_rows');
        else record.status = 'reading';
        saveMockDb();
        return ok(contactImportSchema, toImport(record), 202);
      });
    }),
  ),

  http.get(`${CONTACTS}/imports/:importId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, business } = context(request, String(params.businessId));
      const record = findImport(db, business.id, String(params.importId));
      advance(db, record, business);
      saveMockDb();
      return ok(contactImportSchema, toImport(record));
    }),
  ),

  http.post(`${CONTACTS}/imports/:importId/start`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role } = context(request, String(params.businessId));
      const record = findImport(db, business.id, String(params.importId));
      requirePermission(role, 'drafts.write');
      const body = parseInput(startContactImportRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        if (record.status !== 'preview_ready' || record.preview === null) {
          throw conflict('invalid_state', 'This import is not ready to start.');
        }
        const columns = record.preview.columns.map((c) => c.index);
        const mapped = body.mapping.map((m) => m.column);
        const offered = new Set<string>(record.preview.fields.map((f) => f.id));
        const unknownField = body.mapping.findIndex(
          (m) => m.field !== null && !offered.has(m.field),
        );
        if (
          mapped.length !== columns.length ||
          !columns.every((column) => mapped.includes(column))
        ) {
          throw new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
            issues: [{ path: 'mapping', code: 'custom', message: 'Map every column once' }],
          });
        }
        if (unknownField !== -1) {
          throw new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
            issues: [
              {
                path: `mapping.${String(unknownField)}.field`,
                code: 'custom',
                message: 'This field cannot be imported',
              },
            ],
          });
        }
        record.status = 'importing';
        record.mapping = body.mapping;
        record.matchRule = body.matchRule ?? 'fill_empty';
        record.importTag = `Import ${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: business.timezone }).format(new Date())}`;
        record.consent = {
          whatsapp: {
            basis: body.consent.whatsapp.basis,
            note: body.consent.whatsapp.note ?? null,
          },
          email: { basis: body.consent.email.basis, note: body.consent.email.note ?? null },
        };
        record.counts = {
          totalRows: record.preview.totalRows,
          processedRows: 0,
          created: 0,
          updated: 0,
          duplicates: 0,
          failed: 0,
          skipped: 0,
        };
        record.startedBy = actorFor(db, auth.userId);
        saveMockDb();
        return ok(contactImportSchema, toImport(record), 202);
      });
    }),
  ),

  http.post(`${CONTACTS}/imports/:importId/cancel`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role } = context(request, String(params.businessId));
      const record = findImport(db, business.id, String(params.importId));
      requirePermission(role, 'drafts.write');
      return idempotent(request, auth, db, () => {
        if (['completed', 'failed', 'cancelled'].includes(record.status)) {
          throw conflict('invalid_state', 'This import has already finished.');
        }
        record.status = 'cancelled';
        record.finishedAt = iso();
        deleteMockObject(db, record.objectId);
        saveMockDb();
        return ok(contactImportSchema, toImport(record));
      });
    }),
  ),

  http.post(`${CONTACTS}/imports/:importId/error-report-link`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, business, role } = context(request, String(params.businessId));
      const record = findImport(db, business.id, String(params.importId));
      requirePermission(role, 'drafts.write');
      if (!record.hasErrorReport) {
        throw conflict('invalid_state', 'This import has no error report.');
      }
      const csv = csvOf([
        ['Row', 'Reason'],
        ...record.errors.map((e) => [String(e.row), e.reason]),
      ]);
      const link = offerDownload(db, business.id, `import-errors-${record.id}.csv`, csv);
      saveMockDb();
      return ok(signedDownloadSchema, link);
    }),
  ),

  http.get(`${CONTACTS}/exports`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, business, role } = context(request, String(params.businessId));
      requirePermission(role, 'contacts.export');
      const url = new URL(request.url);
      const cursor = url.searchParams.get('cursor');
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '20') || 20, 1), 100);
      const all = store(db)
        .exports.filter((item) => item.businessId === business.id)
        .sort((a, b) => b.id.localeCompare(a.id));
      const filtered = cursor ? all.filter((item) => item.id < cursor) : all;
      const page = filtered.slice(0, limit);
      return ok(contactExportListSchema, {
        data: page.map((item) => toExport(item)),
        nextCursor: filtered.length > limit ? (page.at(-1)?.id ?? null) : null,
      });
    }),
  ),

  http.post(`${CONTACTS}/exports`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role } = context(request, String(params.businessId));
      requirePermission(role, 'contacts.export');
      const filters = parseInput(contactFiltersSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        const record: MockExport = {
          id: uuidv7(),
          businessId: business.id,
          status: 'queued',
          failureReason: null,
          jobId: null,
          rowCount: null,
          fileName: null,
          createdAt: iso(),
          finishedAt: null,
          fileExpiresAt: null,
          filters,
          csv: null,
        };
        store(db).exports.push(record);
        saveMockDb();
        return ok(contactExportSchema, toExport(record), 202);
      });
    }),
  ),

  http.get(`${CONTACTS}/exports/:exportId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, business, role } = context(request, String(params.businessId));
      requirePermission(role, 'contacts.export');
      const record = findExport(db, business.id, String(params.exportId));
      if (record.status === 'queued') {
        const { csv, rowCount } = exportCsv(db, business, record.filters);
        const now = new Date();
        record.status = 'completed';
        record.csv = csv;
        record.rowCount = rowCount;
        record.fileName = `contacts-${now.toISOString().slice(0, 10)}.csv`;
        record.finishedAt = now.toISOString();
        record.fileExpiresAt = new Date(now.getTime() + EXPORT_FILE_LIFETIME_MS).toISOString();
        saveMockDb();
      }
      return ok(contactExportSchema, toExport(record));
    }),
  ),

  http.post(`${CONTACTS}/exports/:exportId/link`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, business, role } = context(request, String(params.businessId));
      requirePermission(role, 'contacts.export');
      const record = findExport(db, business.id, String(params.exportId));
      if (record.status !== 'completed' || record.csv === null || record.fileName === null) {
        throw conflict('invalid_state', 'This export is not ready.');
      }
      if (record.fileExpiresAt !== null && Date.parse(record.fileExpiresAt) <= Date.now()) {
        throw conflict('export_expired', 'This export file has been deleted.');
      }
      const link = offerDownload(db, business.id, record.fileName, record.csv);
      saveMockDb();
      return ok(signedDownloadSchema, link);
    }),
  ),

  /** Stands in for a signed GET on object storage: works until the link expires. */
  http.get(`${DOWNLOADS}/:downloadId`, ({ params }) => {
    const download = store(getMockDb()).downloads.find((d) => d.id === params.downloadId);
    if (download === undefined || Date.parse(download.expiresAt) <= Date.now()) {
      return new Response('<Error><Code>AccessDenied</Code></Error>', {
        status: 403,
        headers: { 'Content-Type': 'application/xml' },
      });
    }
    return new Response(download.content, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${download.fileName}"`,
      },
    });
  }),

  ...storageHandlers,
];
