/**
 * The storage interface (D20). Published on day 8; the implementation (S3-compatible client for
 * Cloudflare R2, MinIO locally and in CI) landed on day 9: `createS3Storage(...)` (s3-storage.ts),
 * or `createStorageFromEnv(logger)` in the API and worker.
 *
 * Rules every implementation keeps:
 * - Business scope: every method acts on the business of the current request or job context
 *   (`getContext()`); keys are built with that business ID and every key passed in is checked with
 *   assertKeyInBusiness. A module can never reach another business's prefix.
 * - Keys are server-chosen (keys.ts) and never sent to the browser. Responses carry URLs built by
 *   the server: SignedUpload / SignedDownload (contracts, storage.ts) and public media URLs.
 * - Signed uploads are presigned PUTs that sign Content-Type and Content-Length, so the browser must
 *   send exactly the declared type and size; type and size limits are checked before signing. R2
 *   does not accept presigned POST policies, so a size range cannot be signed: the size is fixed.
 *   `confirmUpload` then checks the object exists with that size, and the worker checks the real
 *   type from the first bytes (`readHead`).
 * - Credentials (access key, secret) are platform config read only inside packages/storage, never
 *   logged and never sent to Sentry (CLAUDE.md rules 6, 9).
 * - Errors: a storage outage is SERVICE_UNAVAILABLE (D9); a key outside the business is NOT_FOUND.
 */
import type { FileTypeRule, SignedDownload, SignedUpload } from '@marketing-os/contracts';
import type { StorageArea, StorageBucket, StorageKey } from './keys.js';

export interface ObjectInfo {
  key: StorageKey;
  bucket: StorageBucket;
  sizeBytes: number;
  contentType: string | null;
}

export interface CreateUploadInput {
  area: StorageArea;
  /** The UUID v7 of the row the file belongs to. */
  objectId: string;
  /** Fixed object name, e.g. `original.jpg` (never the user's file name). */
  name: string;
  /** The declared type and size, checked against `allowed` before signing. */
  contentType: string;
  sizeBytes: number;
  /** The module's accepted types (e.g. BROCHURE_FILE_TYPES). */
  allowed: readonly FileTypeRule[];
  /** Default SIGNED_LINK_TTL_SECONDS (15 minutes). */
  expiresInSeconds?: number;
}

export interface Storage {
  /** Chooses the key and returns a presigned PUT link for it. */
  createUpload(input: CreateUploadInput): Promise<{ key: StorageKey; upload: SignedUpload }>;

  /** After the browser's PUT: the object exists with the declared size (else null). */
  confirmUpload(key: StorageKey, expectedSizeBytes: number): Promise<ObjectInfo | null>;

  /** A short-lived download link for a private object; `fileName` is the saved name. */
  createDownload(
    key: StorageKey,
    options: { fileName: string; expiresInSeconds?: number },
  ): Promise<SignedDownload>;

  /** The public URL of a public object (media area), on the public media address (D21). */
  publicUrl(key: StorageKey): string;

  head(key: StorageKey): Promise<ObjectInfo | null>;
  /** The first bytes, for the real-type check (magic bytes). */
  readHead(key: StorageKey, bytes: number): Promise<Uint8Array>;
  read(key: StorageKey): Promise<Uint8Array>;
  write(
    input: { area: StorageArea; objectId: string; name: string; contentType: string },
    body: Uint8Array,
  ): Promise<StorageKey>;
  /** Copies between areas of the same business (e.g. media-incoming → media after the check). */
  copy(
    from: StorageKey,
    to: { area: StorageArea; objectId: string; name: string },
  ): Promise<StorageKey>;
  delete(key: StorageKey): Promise<void>;
  /** Deletes every object of one row (all names under area/objectId). */
  deleteObject(area: StorageArea, objectId: string): Promise<void>;
}

/** Large files piece by piece, so that they are never held whole (day 22). Same rules as Storage. */
export interface RangeStorage {
  /** `length` bytes from `start` on: at most 8 MB, fewer at the end of the file. */
  readRange(key: StorageKey, start: number, length: number): Promise<Uint8Array>;
  /**
   * `write` for a large file: every piece is WRITE_PIECE_BYTES long, only the last may be shorter. The file
   * appears when all pieces are there; if one fails, or `pieces` throws, nothing is written.
   */
  writePieces(
    input: { area: StorageArea; objectId: string; name: string; contentType: string },
    pieces: AsyncIterable<Uint8Array>,
  ): Promise<StorageKey>;
}

/** Day 33 (D36): only for the job that deletes a whole business; on its own, so no other module comes near it. */
export interface BusinessFilesStorage {
  /** Deletes every file of the current business, in every bucket and area. The number deleted. */
  deleteBusinessFiles(): Promise<number>;
}
