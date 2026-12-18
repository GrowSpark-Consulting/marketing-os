/**
 * Mock object storage for signed uploads (contracts shared/storage.ts, D20). The mock API hands out
 * `SignedUpload` links to `{API}/__mock-storage/{objectId}`; the PUT handler below stands in for R2
 * or MinIO and checks what the real presigned PUT checks: the link has not expired, Content-Type is
 * the signed one, and the body has exactly the declared size (403 otherwise, as storage answers).
 *
 * It keeps the first bytes of each file so a mock job can check the real type, as the worker does
 * (a `.pdf` that does not start with `%PDF` fails with `wrong_type`). Keys are never sent to the
 * browser here either: the link holds only a random object ID.
 */
import { SIGNED_LINK_TTL_SECONDS, type SignedUpload } from '@marketing-os/contracts';
import { http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { getMockDb, saveMockDb, uuidv7, type MockDb } from './db';

const STORAGE_BASE = `${API_BASE_URL}/__mock-storage`;
/** How many first bytes are kept for the real-type check. */
const HEAD_BYTES = 16;

export type MockStoredObject = {
  id: string;
  businessId: string;
  contentType: string;
  sizeBytes: number;
  expiresAt: string;
  /** Set when the PUT succeeded. */
  uploadedAt: string | null;
  /** The first bytes, hex (for the real-type check). */
  head: string | null;
};

type MockDbWithStorage = MockDb & { storage?: MockStoredObject[] };

function objects(db: MockDb): MockStoredObject[] {
  const withStorage = db as MockDbWithStorage;
  withStorage.storage ??= [];
  return withStorage.storage;
}

/** Signs an upload for one object of `businessId` (the server chose type and size checks before). */
export function createMockUpload(
  db: MockDb,
  input: { businessId: string; contentType: string; sizeBytes: number },
): { objectId: string; upload: SignedUpload } {
  const object: MockStoredObject = {
    id: uuidv7(),
    businessId: input.businessId,
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    expiresAt: new Date(Date.now() + SIGNED_LINK_TTL_SECONDS * 1000).toISOString(),
    uploadedAt: null,
    head: null,
  };
  objects(db).push(object);
  return {
    objectId: object.id,
    upload: {
      url: `${STORAGE_BASE}/${object.id}`,
      method: 'PUT',
      headers: { 'Content-Type': input.contentType },
      expiresAt: object.expiresAt,
    },
  };
}

/** The object if it was uploaded with the declared size; undefined otherwise. */
export function uploadedMockObject(
  db: MockDb,
  businessId: string,
  objectId: string,
): MockStoredObject | undefined {
  const object = objects(db).find((o) => o.id === objectId && o.businessId === businessId);
  return object?.uploadedAt ? object : undefined;
}

/** Removes an object (cancel, delete). */
export function deleteMockObject(db: MockDb, objectId: string): void {
  const withStorage = db as MockDbWithStorage;
  withStorage.storage = objects(db).filter((o) => o.id !== objectId);
}

/** Test helper: stores an object as if the browser had PUT `bytes`. */
export function putMockObject(db: MockDb, objectId: string, bytes: Uint8Array): boolean {
  const object = objects(db).find((o) => o.id === objectId);
  if (object === undefined || bytes.byteLength !== object.sizeBytes) return false;
  object.uploadedAt = new Date().toISOString();
  object.head = toHex(bytes.slice(0, HEAD_BYTES));
  return true;
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The real type of a stored object from its first bytes (a few magic numbers, as the worker). */
export function sniffMockType(object: MockStoredObject): 'pdf' | 'zip' | 'text' | 'other' {
  const head = object.head ?? '';
  if (head.startsWith('25504446')) return 'pdf'; // %PDF
  if (head.startsWith('504b0304')) return 'zip'; // PK.. (DOCX, XLSX)
  const bytes = head.match(/../g)?.map((pair) => Number.parseInt(pair, 16)) ?? [];
  const printable = bytes.every((b) => b === 9 || b === 10 || b === 13 || (b >= 32 && b !== 127));
  return printable && bytes.length > 0 ? 'text' : 'other';
}

/** Storage's own refusal: an XML body in real life; the status is what clients act on. */
function refused(): Response {
  return new Response('<Error><Code>AccessDenied</Code></Error>', {
    status: 403,
    headers: { 'Content-Type': 'application/xml' },
  });
}

export const storageHandlers = [
  http.put(`${STORAGE_BASE}/:objectId`, async ({ request, params }) => {
    const db = getMockDb();
    const object = objects(db).find((o) => o.id === params.objectId);
    if (object === undefined || Date.parse(object.expiresAt) <= Date.now()) return refused();
    if (request.headers.get('Content-Type') !== object.contentType) return refused();
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (!putMockObject(db, object.id, bytes)) return refused();
    saveMockDb();
    return new Response(null, { status: 200, headers: { ETag: `"${object.id}"` } });
  }),
];
