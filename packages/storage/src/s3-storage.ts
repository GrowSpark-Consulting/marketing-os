/**
 * The S3-compatible implementation of Storage (D20): Cloudflare R2 on staging and production,
 * MinIO locally and in CI. See storage.ts for the rules every method keeps.
 *
 * - Business scope: every method takes the business from `getContext()`. Keys are built from it,
 *   and every key passed in is checked with assertKeyInBusiness; another business's key answers
 *   NotFoundError (404, CLAUDE.md rule 4), before any call to storage.
 * - Presigned PUTs sign `content-type` and `content-length` (signableHeaders), so the browser must
 *   send exactly the declared type and size. Checksums are only sent when an operation requires
 *   them (`requestChecksumCalculation: 'WHEN_REQUIRED'`): the SDK's default CRC32 would otherwise be
 *   part of the presigned request and break browser uploads (and R2/MinIO differ in support).
 * - Errors: a network failure or a 5xx from storage is SERVICE_UNAVAILABLE (D9); anything else
 *   unexpected (e.g. wrong credentials) is INTERNAL. Messages never carry keys or credentials.
 */
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type CompletedPart,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { SIGNED_LINK_TTL_SECONDS, type FileTypeRule } from '@marketing-os/contracts';
import {
  getContext,
  InternalError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '@marketing-os/core';
import type { StorageConfig } from './config.js';
import {
  assertKeyInBusiness,
  bucketOf,
  businessPrefixes,
  buildObjectKey,
  StorageKeyError,
  STORAGE_AREAS,
  type StorageArea,
  type StorageBucket,
  type StorageKey,
} from './keys.js';
import type {
  BusinessFilesStorage,
  CreateUploadInput,
  ObjectInfo,
  RangeStorage,
  Storage,
} from './storage.js';

/** Signed links last at most this long (R2 and S3 allow up to 7 days; we never need more). */
const MAX_LINK_SECONDS = 60 * 60;
/** One `readRange` holds at most this much in memory. */
const MAX_RANGE_BYTES = 8 * 1024 * 1024;
/** One piece of `writePieces`: the smallest S3 takes. R2 wants all but the last the same size. */
export const WRITE_PIECE_BYTES = 5 * 1024 * 1024;

export interface S3StorageOptions {
  config: StorageConfig;
  now?: () => Date;
}

/** Status code of an SDK error, if it has one. */
function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('$metadata' in error)) return undefined;
  const metadata = (error as { $metadata?: { httpStatusCode?: number } }).$metadata;
  return metadata?.httpStatusCode;
}

function isNotFound(error: unknown): boolean {
  const name = error instanceof Error ? error.name : '';
  return name === 'NotFound' || name === 'NoSuchKey' || statusOf(error) === 404;
}

/** Maps a failure from storage to the error the caller sees (no key, no credentials in it). */
function storageFailure(error: unknown): Error {
  const status = statusOf(error);
  if (status === undefined || status >= 500 || status === 429) {
    return new ServiceUnavailableError(undefined, { cause: error });
  }
  return new InternalError(undefined, { cause: error });
}

/** `attachment` with an ASCII fallback and the UTF-8 name (RFC 6266 / RFC 8187). */
export function contentDisposition(fileName: string): string {
  const fallback = fileName.replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 150) || 'download';
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function checkLifetime(seconds: number | undefined): number {
  const value = seconds ?? SIGNED_LINK_TTL_SECONDS;
  if (!Number.isInteger(value) || value < 1 || value > MAX_LINK_SECONDS) {
    throw new InternalError(undefined, { cause: new Error('Invalid signed link lifetime') });
  }
  return value;
}

/** The declared type and size must match one of the module's rules (checked again here). */
function checkDeclared(input: CreateUploadInput): void {
  const rule: FileTypeRule | undefined = input.allowed.find(
    (candidate) => candidate.contentType === input.contentType,
  );
  const issues: { path: string; code: string; message: string }[] = [];
  if (rule === undefined) {
    issues.push({
      path: 'contentType',
      code: 'file_type_not_allowed',
      message: 'This file type is not accepted',
    });
  } else if (
    !Number.isInteger(input.sizeBytes) ||
    input.sizeBytes < 1 ||
    input.sizeBytes > rule.maxBytes
  ) {
    issues.push({
      path: 'sizeBytes',
      code: 'file_too_large',
      message: 'The file is empty or too large',
    });
  }
  if (issues.length > 0) {
    throw new ValidationError('The request is invalid.', { details: { issues } });
  }
}

export function createS3Storage(
  options: S3StorageOptions,
): Storage & RangeStorage & BusinessFilesStorage {
  const { config } = options;
  const now = options.now ?? (() => new Date());
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // R2 and MinIO both accept path-style addressing; it needs no wildcard DNS locally.
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 3,
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000 },
  });

  const bucketName = (bucket: StorageBucket) =>
    bucket === 'public'
      ? config.publicBucket
      : bucket === 'temp'
        ? config.tempBucket
        : config.privateBucket;

  /** The current business's key, checked; another business's key is a 404. */
  function own(key: string): StorageKey {
    const businessId = getContext().requireBusinessId();
    try {
      return assertKeyInBusiness(key, businessId);
    } catch (error) {
      if (error instanceof StorageKeyError) throw new NotFoundError();
      throw error;
    }
  }

  function newKey(input: { area: StorageArea; objectId: string; name: string }): StorageKey {
    const businessId = getContext().requireBusinessId();
    try {
      return buildObjectKey({ businessId, ...input });
    } catch (error) {
      // A module passed a bad area, object ID or name: a bug, never user input.
      throw new InternalError(undefined, { cause: error });
    }
  }

  async function send<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw storageFailure(error);
    }
  }

  async function head(key: StorageKey): Promise<ObjectInfo | null> {
    const bucket = bucketOf(key);
    try {
      const result = await client.send(
        new HeadObjectCommand({ Bucket: bucketName(bucket), Key: key }),
      );
      return {
        key,
        bucket,
        sizeBytes: result.ContentLength ?? 0,
        contentType: result.ContentType ?? null,
      };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw storageFailure(error);
    }
  }

  async function getBytes(key: StorageKey, range?: string): Promise<Uint8Array> {
    try {
      const result = await client.send(
        new GetObjectCommand({
          Bucket: bucketName(bucketOf(key)),
          Key: key,
          ...(range === undefined ? {} : { Range: range }),
        }),
      );
      if (result.Body === undefined) return new Uint8Array();
      return await result.Body.transformToByteArray();
    } catch (error) {
      if (isNotFound(error)) throw new NotFoundError();
      throw storageFailure(error);
    }
  }

  async function deleteKey(key: StorageKey): Promise<void> {
    await send(() =>
      client.send(new DeleteObjectCommand({ Bucket: bucketName(bucketOf(key)), Key: key })),
    );
  }

  return {
    async createUpload(input) {
      checkDeclared(input);
      const key = newKey(input);
      const expiresIn = checkLifetime(input.expiresInSeconds);
      const signedAt = now();
      const url = await send(() =>
        getSignedUrl(
          client,
          new PutObjectCommand({
            Bucket: bucketName(bucketOf(key)),
            Key: key,
            ContentType: input.contentType,
            ContentLength: input.sizeBytes,
          }),
          {
            expiresIn,
            signingDate: signedAt,
            signableHeaders: new Set(['content-type', 'content-length']),
          },
        ),
      );
      return {
        key,
        upload: {
          url,
          method: 'PUT',
          headers: { 'Content-Type': input.contentType },
          expiresAt: new Date(signedAt.getTime() + expiresIn * 1000).toISOString(),
        },
      };
    },

    async confirmUpload(key, expectedSizeBytes) {
      const info = await head(own(key));
      if (info === null || info.sizeBytes !== expectedSizeBytes) return null;
      return info;
    },

    async createDownload(key, downloadOptions) {
      const checked = own(key);
      const bucket = bucketOf(checked);
      if (bucket === 'public') {
        throw new InternalError(undefined, {
          cause: new Error('Public objects are served by publicUrl, not signed links'),
        });
      }
      const expiresIn = checkLifetime(downloadOptions.expiresInSeconds);
      const signedAt = now();
      const url = await send(() =>
        getSignedUrl(
          client,
          new GetObjectCommand({
            Bucket: bucketName(bucket),
            Key: checked,
            ResponseContentDisposition: contentDisposition(downloadOptions.fileName),
          }),
          { expiresIn, signingDate: signedAt },
        ),
      );
      return {
        url,
        fileName: downloadOptions.fileName,
        expiresAt: new Date(signedAt.getTime() + expiresIn * 1000).toISOString(),
      };
    },

    publicUrl(key) {
      const checked = own(key);
      if (bucketOf(checked) !== 'public') {
        throw new InternalError(undefined, {
          cause: new Error('Only objects in a public area have a public URL'),
        });
      }
      return `${config.publicBaseUrl}/${checked}`;
    },

    async head(key) {
      return head(own(key));
    },

    async readHead(key, bytes) {
      if (!Number.isInteger(bytes) || bytes < 1 || bytes > 64 * 1024) {
        throw new InternalError(undefined, { cause: new Error('readHead takes 1 to 65536 bytes') });
      }
      return getBytes(own(key), `bytes=0-${String(bytes - 1)}`);
    },

    async read(key) {
      return getBytes(own(key));
    },

    async readRange(key, start, length) {
      const whole = Number.isSafeInteger(start) && Number.isSafeInteger(length);
      if (!whole || start < 0 || length < 1 || length > MAX_RANGE_BYTES) {
        throw new InternalError(undefined, { cause: new Error('readRange takes 1 to 8 MB') });
      }
      return getBytes(own(key), `bytes=${String(start)}-${String(start + length - 1)}`);
    },

    async write(input, body) {
      const key = newKey(input);
      await send(() =>
        client.send(
          new PutObjectCommand({
            Bucket: bucketName(bucketOf(key)),
            Key: key,
            Body: body,
            ContentType: input.contentType,
            ContentLength: body.byteLength,
          }),
        ),
      );
      return key;
    },

    async writePieces(input, pieces) {
      const key = newKey(input);
      const object = { Bucket: bucketName(bucketOf(key)), Key: key };
      const { UploadId } = await send(() =>
        client.send(
          new CreateMultipartUploadCommand({ ...object, ContentType: input.contentType }),
        ),
      );
      const upload = { ...object, UploadId };
      try {
        const parts: CompletedPart[] = [];
        let ended = false;
        for await (const piece of pieces) {
          const length = piece.byteLength;
          if (ended || length < 1 || length > WRITE_PIECE_BYTES) {
            throw new InternalError(undefined, {
              cause: new Error('writePieces takes pieces of 5 MB, only the last may be shorter'),
            });
          }
          ended = length < WRITE_PIECE_BYTES;
          const PartNumber = parts.length + 1;
          const { ETag } = await send(() =>
            client.send(
              new UploadPartCommand({ ...upload, PartNumber, Body: piece, ContentLength: length }),
            ),
          );
          parts.push({ ETag, PartNumber });
        }
        if (parts.length === 0) {
          throw new InternalError(undefined, { cause: new Error('writePieces got no pieces') });
        }
        await send(() =>
          client.send(
            new CompleteMultipartUploadCommand({ ...upload, MultipartUpload: { Parts: parts } }),
          ),
        );
        return key;
      } catch (error) {
        // The first error is the one to report. Pieces left behind are not readable, and R2 drops them
        // after 7 days.
        await client.send(new AbortMultipartUploadCommand(upload)).catch(() => undefined);
        throw error;
      }
    },

    async copy(from, to) {
      const source = own(from);
      const target = newKey(to);
      await send(() =>
        client.send(
          new CopyObjectCommand({
            Bucket: bucketName(bucketOf(target)),
            Key: target,
            CopySource: `${bucketName(bucketOf(source))}/${source}`,
          }),
        ),
      );
      return target;
    },

    async delete(key) {
      return deleteKey(own(key));
    },

    async deleteObject(area, objectId) {
      // Built (and so checked) like any key: the prefix can only be this business's row.
      const prefix = newKey({ area, objectId, name: 'x' }).replace(/x$/, '');
      const bucket = bucketName(STORAGE_AREAS[area]);
      let token: string | undefined;
      do {
        const page = await send(() =>
          client.send(
            new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
          ),
        );
        for (const item of page.Contents ?? []) {
          if (item.Key === undefined) continue;
          // One by one: DeleteObjects needs a checksum header that R2 and MinIO treat differently,
          // and a row has only a handful of objects.
          await deleteKey(own(item.Key));
        }
        token = page.IsTruncated === true ? page.NextContinuationToken : undefined;
      } while (token !== undefined);
    },

    async deleteBusinessFiles() {
      const prefixes = businessPrefixes(getContext().requireBusinessId());
      let deleted = 0;
      for (const Bucket of [config.privateBucket, config.publicBucket, config.tempBucket]) {
        for (const Prefix of prefixes) {
          // Always the first page again: what was on it is gone.
          for (;;) {
            const page = await send(() =>
              client.send(new ListObjectsV2Command({ Bucket, Prefix, MaxKeys: 200 })),
            );
            const keys = (page.Contents ?? []).flatMap((item) => item.Key ?? []);
            if (keys.length === 0) break;
            // Each on its own (see deleteObject), a few at a time.
            for (let i = 0; i < keys.length; i += 20) {
              await Promise.all(
                keys
                  .slice(i, i + 20)
                  .map((Key) => send(() => client.send(new DeleteObjectCommand({ Bucket, Key })))),
              );
            }
            deleted += keys.length;
          }
        }
      }
      return deleted;
    },
  };
}

/**
 * Storage when STORAGE_ENDPOINT is not set: every call is SERVICE_UNAVAILABLE (503), so file routes
 * answer "try later" while the rest of the platform runs.
 */
export function createUnavailableStorage(): Storage & RangeStorage & BusinessFilesStorage {
  const unavailable = (): never => {
    throw new ServiceUnavailableError();
  };
  return {
    createUpload: () => Promise.reject(new ServiceUnavailableError()),
    confirmUpload: () => Promise.reject(new ServiceUnavailableError()),
    createDownload: () => Promise.reject(new ServiceUnavailableError()),
    publicUrl: unavailable,
    head: () => Promise.reject(new ServiceUnavailableError()),
    readHead: () => Promise.reject(new ServiceUnavailableError()),
    read: () => Promise.reject(new ServiceUnavailableError()),
    readRange: () => Promise.reject(new ServiceUnavailableError()),
    write: () => Promise.reject(new ServiceUnavailableError()),
    writePieces: () => Promise.reject(new ServiceUnavailableError()),
    copy: () => Promise.reject(new ServiceUnavailableError()),
    delete: () => Promise.reject(new ServiceUnavailableError()),
    deleteObject: () => Promise.reject(new ServiceUnavailableError()),
    deleteBusinessFiles: () => Promise.reject(new ServiceUnavailableError()),
  };
}
