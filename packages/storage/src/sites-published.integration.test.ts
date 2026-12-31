/**
 * The sites-published bucket (Week 4 plan day 24) against local MinIO: a snapshot is written once and never changed, the
 * host map entry is replaced and deleted, and keys are chosen here only.
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { storageConfigFromEnv } from './config.js';
import { ensureLocalBuckets } from './local-setup.js';
import {
  createSitesPublishedStorage,
  hostKey,
  snapshotKey,
  type SitesPublishedStorage,
} from './sites-published.js';

const config = storageConfigFromEnv(process.env);
if (config?.sitesBucket === undefined) {
  throw new Error('STORAGE_SITES_BUCKET is not set. Copy .env.example and run pnpm storage:setup.');
}

let sites: SitesPublishedStorage;
beforeAll(async () => {
  await ensureLocalBuckets(config);
  sites = createSitesPublishedStorage(config);
});

const bytes = (text: string) => new TextEncoder().encode(text);

describe('sites-published', () => {
  it('writes a snapshot once: the same bytes again are fine, other bytes are 409', async () => {
    const siteId = randomUUID();
    await sites.putSnapshot(siteId, 1, bytes('{"v":1}'));
    await sites.putSnapshot(siteId, 1, bytes('{"v":1}'));
    await expect(sites.putSnapshot(siteId, 1, bytes('{"v":2}'))).rejects.toMatchObject({
      status: 409,
    });
    expect(new TextDecoder().decode((await sites.getSnapshot(siteId, 1)) ?? new Uint8Array())).toBe(
      '{"v":1}',
    );
    expect(await sites.getSnapshot(siteId, 2)).toBeNull();
  });

  it('replaces and deletes a host map entry', async () => {
    const host = `t-${randomUUID().slice(0, 8)}.sites.localhost`;
    await sites.putHost(host, bytes('{"a":1}'));
    await sites.putHost(host, bytes('{"a":2}'));
    await sites.deleteHost(host);
    await sites.deleteHost(host);
  });

  it('builds keys only from a site ID, a version number and a stored host', () => {
    expect(snapshotKey('019b7400-0000-7000-8000-000000000001', 3)).toBe(
      'sites/019b7400-0000-7000-8000-000000000001/versions/3.json',
    );
    expect(() => snapshotKey('../x', 1)).toThrow();
    expect(() => snapshotKey('019b7400-0000-7000-8000-000000000001', 0)).toThrow();
    expect(hostKey('www.example.com')).toBe('hosts/www.example.com.json');
    expect(() => hostKey('Example.com')).toThrow();
    expect(() => hostKey('example.com:8080')).toThrow();
    expect(() => hostKey('../hosts')).toThrow();
  });
});
