import type { ContactImport, SignedUpload } from '@marketing-os/contracts';
import { setupServer } from 'msw/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEndpoints } from '@/lib/api/endpoints';
import { ApiRequestError, moduleConflictReason, validationIssues } from '@/lib/api/errors';
import { accountHandlers } from './accounts';
import { contactImportHandlers } from './contact-imports';
import { contactHandlers } from './contacts';
import { resetMockDb, type MockDb } from './db';

const server = setupServer(...accountHandlers, ...contactImportHandlers, ...contactHandlers);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterAll(() => {
  server.close();
});

let db: MockDb;
beforeEach(() => {
  db = resetMockDb();
});

const api = createEndpoints(() => Promise.resolve('mock-token'));
let keyCount = 0;
const key = () => `import-key-${String((keyCount += 1))}`;

const CSV = 'text/csv';
const CSV_BYTES = new TextEncoder().encode('Full name,Mobile no.\nRahul,9840012345\n');

function businessNamed(name: string): string {
  const business = db.businesses.find((b) => b.name === name);
  if (!business) throw new Error(`No seeded business ${name}`);
  return business.id;
}

function signInAs(email: string): void {
  const user = db.users.find((u) => u.email === email);
  if (!user) throw new Error(`No seeded user ${email}`);
  db.currentUserId = user.id;
}

async function failure(promise: Promise<unknown>): Promise<ApiRequestError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof ApiRequestError)) throw new Error('Expected the request to fail');
  return error;
}

function put(upload: SignedUpload, bytes: Uint8Array<ArrayBuffer>): Promise<Response> {
  return fetch(upload.url, {
    method: upload.method,
    headers: upload.headers,
    body: bytes,
  });
}

/** Create, upload, complete and read once: the preview is ready. */
async function readyImport(businessId: string, fileName = 'patients.csv'): Promise<ContactImport> {
  const created = await api.createContactImport(
    businessId,
    { fileName, contentType: CSV, sizeBytes: CSV_BYTES.byteLength },
    key(),
  );
  expect(created.import.status).toBe('uploading');
  expect((await put(created.upload, CSV_BYTES)).status).toBe(200);
  const completed = await api.completeContactImport(businessId, created.import.id, key());
  expect(completed.status).toBe('reading');
  return api.getContactImport(businessId, created.import.id);
}

const CONSENT = {
  whatsapp: { basis: 'consented' as const, note: 'Signed our paper form, 2026' },
  email: { basis: 'unknown' as const },
};

describe('mock contact import', () => {
  it('reads a preview, imports with matching and merging, and writes consent', async () => {
    const id = businessNamed('Sunrise Dental');
    const before = (await api.listContacts(id, { limit: 100 })).data.length;
    const ready = await readyImport(id);
    expect(ready.status).toBe('preview_ready');
    expect(ready.preview?.totalRows).toBe(6);
    expect(ready.preview?.suggestedMapping[1]).toMatchObject({
      column: 1,
      field: 'phone',
      confidence: 'high',
    });
    // Active custom fields can be mapped too.
    expect(ready.preview?.fields.some((f) => f.id.startsWith('custom:'))).toBe(true);

    const mapping = (ready.preview?.suggestedMapping ?? []).map(({ column, field }) => ({
      column,
      field,
    }));
    const started = await api.startContactImport(
      id,
      ready.id,
      { mapping, consent: CONSENT },
      key(),
    );
    expect(started.status).toBe('importing');

    const done = await api.getContactImport(id, ready.id);
    expect(done.status).toBe('completed');
    // Rows 1, 2, 4 are new; row 3 updates the first contact; row 5 fails; row 6 merges into row 1.
    expect(done.counts).toMatchObject({ totalRows: 6, created: 3, updated: 1, failed: 1 });
    expect(done.hasErrorReport).toBe(true);

    const after = await api.listContacts(id, { limit: 100 });
    expect(after.data).toHaveLength(before + 3);
    const rahul = after.data.find((c) => c.name === 'Rahul Verma');
    expect(rahul?.source).toBe('import');
    const contact = await api.getContact(id, rahul?.id ?? '');
    // Row 6 added its tag to the same contact.
    expect([...contact.tags].sort()).toEqual(['Braces', expect.stringMatching(/^Import /), 'VIP']);
    expect(contact.consent.whatsapp?.status).toBe('granted');
    // As the API saves it: the approved statement, then the note.
    expect(contact.consent.whatsapp?.wording).toBe(
      'I confirm these contacts agreed to receive WhatsApp messages from Sunrise Dental, and I can provide proof on request. Signed our paper form, 2026',
    );
    expect(contact.consent.email).toBeNull();

    const link = await api.getImportErrorReportLink(id, ready.id);
    const report = await (await fetch(link.url)).text();
    expect(report).toContain('Row,Reason');
    expect(report).toContain('5,No valid phone number or email');
  });

  it('checks the mapping and the consent note, and refuses start before the preview', async () => {
    const id = businessNamed('Sunrise Dental');
    const created = await api.createContactImport(
      id,
      { fileName: 'a.csv', contentType: CSV, sizeBytes: CSV_BYTES.byteLength },
      key(),
    );
    const early = await failure(
      api.startContactImport(
        id,
        created.import.id,
        { mapping: [{ column: 0, field: 'phone' }], consent: CONSENT },
        key(),
      ),
    );
    expect(moduleConflictReason(early)).toBe('invalid_state');

    const ready = await readyImport(id);
    const noIdentity = await failure(
      api.startContactImport(
        id,
        ready.id,
        { mapping: [{ column: 0, field: 'name' }], consent: CONSENT },
        key(),
      ),
    );
    expect(validationIssues(noIdentity).map((i) => i.code)).toContain('identifier_missing');

    const noNote = await failure(
      api.startContactImport(
        id,
        ready.id,
        {
          mapping: (ready.preview?.suggestedMapping ?? []).map(({ column, field }) => ({
            column,
            field,
          })),
          // `consented` needs a note: the API refuses it (a rule the request type does not carry).
          consent: { whatsapp: { basis: 'consented' }, email: { basis: 'unknown' } },
        },
        key(),
      ),
    );
    expect(validationIssues(noNote)[0]?.path).toBe('consent.whatsapp.note');
  });

  it('fails a file whose first bytes are not its type, and named failures', async () => {
    const id = businessNamed('Sunrise Dental');
    const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const fake = await api.createContactImport(
      id,
      { fileName: 'list.xlsx', contentType: xlsx, sizeBytes: CSV_BYTES.byteLength },
      key(),
    );
    await put(fake.upload, CSV_BYTES);
    const wrong = await api.completeContactImport(id, fake.import.id, key());
    expect(wrong).toMatchObject({ status: 'failed', failureReason: 'wrong_type' });

    const empty = await api.createContactImport(
      id,
      { fileName: 'empty.csv', contentType: CSV, sizeBytes: CSV_BYTES.byteLength },
      key(),
    );
    await put(empty.upload, CSV_BYTES);
    expect((await api.completeContactImport(id, empty.import.id, key())).failureReason).toBe(
      'empty_file',
    );

    const tooBig = await failure(
      api.createContactImport(
        id,
        { fileName: 'big.csv', contentType: CSV, sizeBytes: 21 * 1024 * 1024 },
        key(),
      ),
    );
    expect(validationIssues(tooBig)[0]?.code).toBe('file_too_large');
  });

  it('can be cancelled before start; Viewers cannot import; other businesses are 404', async () => {
    const id = businessNamed('Sunrise Dental');
    const ready = await readyImport(id);
    const cancelled = await api.cancelContactImport(id, ready.id, key());
    expect(cancelled.status).toBe('cancelled');

    signInAs('meera@example.com'); // Viewer
    const viewer = await failure(
      api.createContactImport(id, { fileName: 'a.csv', contentType: CSV, sizeBytes: 10 }, key()),
    );
    expect(viewer.status).toBe(403);
    // Any member can read an import.
    expect((await api.getContactImport(id, ready.id)).status).toBe('cancelled');

    const other = await failure(api.getContactImport(businessNamed('Lotus Yoga Studio'), ready.id));
    expect(other.status).toBe(404);
  });
});

describe('mock contact export', () => {
  it('exports the filtered contacts as a formula-safe CSV for Owners and Admins only', async () => {
    const id = businessNamed('Sunrise Dental');
    // A name that would run as a formula in a spreadsheet.
    await api.createContact(id, { name: '=HYPERLINK("x")', phone: '9840099999' }, key());

    const queued = await api.createContactExport(id, {}, key());
    expect(queued.status).toBe('queued');
    const done = await api.getContactExport(id, queued.id);
    expect(done.status).toBe('completed');
    expect(done.rowCount).toBe(24);
    const link = await api.getContactExportLink(id, done.id);
    const bytes = new Uint8Array(await (await fetch(link.url)).arrayBuffer());
    // UTF-8 with BOM (text() would strip it).
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const csv = new TextDecoder().decode(bytes);
    expect(csv.startsWith('Name,Phone,Email,City,Source,Lead status')).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    // An E.164 phone stays clean for re-import.
    expect(csv).toContain(',+919840099999,');

    const leads = await api.createContactExport(id, { leadStatus: ['customer'] }, key());
    expect((await api.getContactExport(id, leads.id)).rowCount).toBe(1);

    signInAs('arjun@example.com'); // Editor
    const editor = await failure(api.createContactExport(id, {}, key()));
    expect(editor.status).toBe(403);
    signInAs('priya@example.com'); // Admin
    expect((await api.getContactExport(id, done.id)).status).toBe('completed');

    const other = await failure(api.getContactExport(businessNamed('Green Leaf Café'), done.id));
    expect(other.status).toBe(404);
  });
});
