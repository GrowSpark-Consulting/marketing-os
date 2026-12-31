/**
 * The sites-published bucket (Week 4 plan day 24; contracts modules/website/snapshot.ts; review P5, P6): published
 * website snapshots and the host map, the only things the renderer (`apps/sites`) reads. Its key can read this bucket
 * only, and it never calls our API, so a customer's site stays online when the app is down.
 *
 * Keys are chosen here, never by a caller, and hold no business ID (a visitor's request names a host, not a business):
 *
 *   sites/{siteId}/versions/{versionNumber}.json    a snapshot; written once, never changed (409 if it exists)
 *   hosts/{host}.json                               which site and version a host shows
 *
 * Only the website module's publish job uses this (apps/worker), in the business context of the site it publishes; the
 * site ID comes from that business's own row. The renderer gets a read-only key for the bucket (infra), never this.
 *
 * Owner: Developer A (storage); this file: Developer B, reviewed by A.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { ConflictError, InternalError, ServiceUnavailableError } from '@marketing-os/core';
import type { StorageConfig } from './config.js';

export interface SitesPublishedStorage {
  /** Writes a snapshot once. Writing the same version again with other bytes is 409; with the same bytes, nothing. */
  putSnapshot(siteId: string, versionNumber: number, body: Uint8Array): Promise<void>;
  /** A snapshot as written, or null. */
  getSnapshot(siteId: string, versionNumber: number): Promise<Uint8Array | null>;
  /** The host map entry of a host (lower case, no port): replaced as a whole. */
  putHost(host: string, body: Uint8Array): Promise<void>;
  deleteHost(host: string): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A host in its stored form (D38): lower case, punycode, labels of letters, digits and hyphens, no port. */
const HOST =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function snapshotKey(siteId: string, versionNumber: number): string {
  if (!UUID.test(siteId) || !Number.isInteger(versionNumber) || versionNumber < 1) {
    throw new InternalError('Invalid snapshot key');
  }
  return `sites/${siteId}/versions/${String(versionNumber)}.json`;
}

export function hostKey(host: string): string {
  if (!HOST.test(host)) throw new InternalError('Invalid host for the host map');
  return `hosts/${host}.json`;
}

const JSON_TYPE = 'application/json';

function statusOf(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

export function createSitesPublishedStorage(config: StorageConfig): SitesPublishedStorage {
  const bucket = config.sitesBucket;
  if (bucket === undefined) return createUnavailableSitesPublishedStorage();
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 3,
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000 },
  });

  async function read(Key: string): Promise<Uint8Array | null> {
    try {
      const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key }));
      return result.Body === undefined
        ? new Uint8Array()
        : await result.Body.transformToByteArray();
    } catch (error) {
      if (statusOf(error) === 404) return null;
      throw new ServiceUnavailableError(undefined, { cause: error });
    }
  }

  async function write(Key: string, Body: Uint8Array, cacheControl: string): Promise<void> {
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key,
          Body,
          ContentType: JSON_TYPE,
          CacheControl: cacheControl,
        }),
      );
    } catch (error) {
      throw new ServiceUnavailableError(undefined, { cause: error });
    }
  }

  return {
    async putSnapshot(siteId, versionNumber, body) {
      const key = snapshotKey(siteId, versionNumber);
      let exists = false;
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        exists = true;
      } catch (error) {
        if (statusOf(error) !== 404) throw new ServiceUnavailableError(undefined, { cause: error });
      }
      if (exists) {
        // A job run again writes the same bytes; anything else would change a published version.
        const current = await read(key);
        if (current !== null && sameBytes(current, body)) return;
        throw new ConflictError('This version is already published.');
      }
      // A version never changes, so it may be cached for long.
      await write(key, body, 'public, max-age=31536000, immutable');
    },
    getSnapshot: (siteId, versionNumber) => read(snapshotKey(siteId, versionNumber)),
    async putHost(host, body) {
      // The renderer reads it again soon after a publish.
      await write(hostKey(host), body, 'no-cache');
    },
    async deleteHost(host) {
      try {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: hostKey(host) }));
      } catch (error) {
        throw new ServiceUnavailableError(undefined, { cause: error });
      }
    },
  };
}

/** Without STORAGE_ENDPOINT or STORAGE_SITES_BUCKET: every call is 503, so publishing answers "try later". */
export function createUnavailableSitesPublishedStorage(): SitesPublishedStorage {
  const no = () =>
    Promise.reject(new ServiceUnavailableError('Publishing websites is not available yet.'));
  return { putSnapshot: no, getSnapshot: no, putHost: no, deleteHost: no };
}

/** From the STORAGE_* variables, as createStorageFromEnv. */
export function sitesPublishedStorageFrom(
  config: StorageConfig | undefined,
): SitesPublishedStorage {
  return config === undefined
    ? createUnavailableSitesPublishedStorage()
    : createSitesPublishedStorage(config);
}

// ---- The renderer's side: read only -----------------------------------------------------------------------------------

/** What `apps/sites` reads: never a write, and nothing outside the sites-published bucket. */
export interface SitesPublishedReader {
  getHost(host: string): Promise<Uint8Array | null>;
  getSnapshot(siteId: string, versionNumber: number): Promise<Uint8Array | null>;
}

export interface SitesReaderConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * The renderer's configuration: the storage endpoint and region, the sites-published bucket, and a key of its own that
 * can only read that bucket (`SITES_READ_ACCESS_KEY_ID`, `SITES_READ_SECRET_ACCESS_KEY`). Undefined when any is missing,
 * so the renderer answers "not available" instead of failing to start. The secret is never logged.
 */
export function sitesReaderConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): SitesReaderConfig | undefined {
  const value = (name: string) => {
    const raw = env[name]?.trim();
    return raw === undefined || raw === '' ? undefined : raw;
  };
  const endpoint = value('STORAGE_ENDPOINT');
  const region = value('STORAGE_REGION');
  const bucket = value('STORAGE_SITES_BUCKET');
  const accessKeyId = value('SITES_READ_ACCESS_KEY_ID');
  const secretAccessKey = value('SITES_READ_SECRET_ACCESS_KEY');
  if (
    endpoint === undefined ||
    region === undefined ||
    bucket === undefined ||
    accessKeyId === undefined ||
    secretAccessKey === undefined ||
    !/^https?:\/\//.test(endpoint)
  ) {
    return undefined;
  }
  return { endpoint, region, bucket, accessKeyId, secretAccessKey };
}

export function createSitesPublishedReader(config: SitesReaderConfig): SitesPublishedReader {
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 3_000, requestTimeout: 10_000 },
  });
  async function read(Key: string): Promise<Uint8Array | null> {
    try {
      const result = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key }));
      return result.Body === undefined
        ? new Uint8Array()
        : await result.Body.transformToByteArray();
    } catch (error) {
      if (statusOf(error) === 404) return null;
      throw new ServiceUnavailableError(undefined, { cause: error });
    }
  }
  return {
    // A host that is not in its stored form is not in the map.
    getHost: (host) => (HOST.test(host) ? read(hostKey(host)) : Promise.resolve(null)),
    getSnapshot: (siteId, versionNumber) => read(snapshotKey(siteId, versionNumber)),
  };
}
