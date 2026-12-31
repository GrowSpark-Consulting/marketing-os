/**
 * Vitest `setupFiles` of every package whose tests store files: when a test file is done, the files of the businesses it
 * created are deleted. Who they are: packages/db/src/test-cleanup/registry.ts, listed before this one in `setupFiles`; a test
 * without a database adds its business IDs itself (`testBusinesses().add(id)`).
 */
import { afterAll } from 'vitest';
import { runWithContext, type TenantDatabase } from '@marketing-os/core';
import { storageConfigFromEnv } from '../config.js';
import { createS3Storage } from '../s3-storage.js';
import { testBusinesses } from './registry.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Storage never touches the database; the context only needs a business ID. */
const noDatabase = { forBusiness: () => ({}) } as unknown as TenantDatabase;
const AT_ONCE = 8;

afterAll(async () => {
  const config = storageConfigFromEnv(process.env);
  const ids = [...testBusinesses()];
  if (config === undefined || ids.length === 0) return;
  if (!LOCAL_HOSTS.has(new URL(config.endpoint).hostname)) return;
  const storage = createS3Storage({ config });
  const next = async (): Promise<void> => {
    for (let id = ids.pop(); id !== undefined; id = ids.pop()) {
      await runWithContext(
        { requestId: 'test-cleanup', actorType: 'system', database: noDatabase, businessId: id },
        () => storage.deleteBusinessFiles(),
      );
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, next));
}, 120_000);
