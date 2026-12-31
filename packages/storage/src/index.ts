import type { Logger } from '@marketing-os/core';
import { storageConfigFromEnv } from './config.js';
import { createS3Storage, createUnavailableStorage } from './s3-storage.js';
import { sitesPublishedStorageFrom, type SitesPublishedStorage } from './sites-published.js';
import type { BusinessFilesStorage, RangeStorage, Storage } from './storage.js';

export * from './keys.js';
export type * from './storage.js';
export { StorageConfigError, storageConfigFromEnv, type StorageConfig } from './config.js';
export {
  createSitesPublishedReader,
  createSitesPublishedStorage,
  createUnavailableSitesPublishedStorage,
  sitesReaderConfigFromEnv,
  type SitesPublishedReader,
  type SitesReaderConfig,
  hostKey,
  sitesPublishedStorageFrom,
  snapshotKey,
  type SitesPublishedStorage,
} from './sites-published.js';
export {
  createS3Storage,
  createUnavailableStorage,
  WRITE_PIECE_BYTES,
  type S3StorageOptions,
} from './s3-storage.js';

/**
 * The storage the API and worker use: S3-compatible storage from the STORAGE_* variables, or, when
 * STORAGE_ENDPOINT is not set, a storage whose every call is 503 (logged once at start-up).
 * An incomplete configuration throws (the process refuses to start).
 */
export function createStorageFromEnv(
  logger: Pick<Logger, 'warn'>,
): Storage & RangeStorage & BusinessFilesStorage {
  const config = storageConfigFromEnv(process.env);
  if (config === undefined) {
    logger.warn('STORAGE_ENDPOINT is not set: file uploads and downloads answer 503');
    return createUnavailableStorage();
  }
  return createS3Storage({ config });
}

/** The sites-published bucket from the STORAGE_* variables (Week 4 plan day 24); 503 on every call without it. */
export function createSitesPublishedStorageFromEnv(): SitesPublishedStorage {
  return sitesPublishedStorageFrom(storageConfigFromEnv(process.env));
}
