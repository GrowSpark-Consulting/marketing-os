import { describe, expect, it } from 'vitest';
import { encode, entryFixture, snapshotFixture, SITE_ID } from '../test/fixture';
import { createSiteLoader, type SnapshotSource } from './site-loader';

const HOST = 'sunrise.sites.example.com';

/** An in-memory bucket that counts reads and can be made to fail. */
function fakeSource() {
  const objects = new Map<string, Uint8Array>();
  const state = { reads: 0, failing: false };
  const read = (key: string) => {
    state.reads += 1;
    if (state.failing) return Promise.reject(new Error('storage down'));
    return Promise.resolve(objects.get(key) ?? null);
  };
  const source: SnapshotSource = {
    getHost: (host) => read(`hosts/${host}.json`),
    getSnapshot: (siteId, n) => read(`sites/${siteId}/versions/${String(n)}.json`),
  };
  return {
    source,
    state,
    putHost: (value: unknown, host = HOST) => objects.set(`hosts/${host}.json`, encode(value)),
    putRaw: (key: string, bytes: Uint8Array) => objects.set(key, bytes),
    deleteHost: (host = HOST) => objects.delete(`hosts/${host}.json`),
    putSnapshot: (n: number, value: unknown = snapshotFixture(n)) =>
      objects.set(`sites/${SITE_ID}/versions/${String(n)}.json`, encode(value)),
  };
}

function clock() {
  let now = 1_000_000;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe('site loader', () => {
  it('answers unavailable when the renderer is not set up', async () => {
    const loader = createSiteLoader({ source: undefined });
    expect(await loader.lookup(HOST)).toEqual({ kind: 'unavailable' });
  });

  it('answers not_found for a host that is not in the map', async () => {
    const bucket = fakeSource();
    const loader = createSiteLoader({ source: bucket.source });
    expect(await loader.lookup('other.example.com')).toEqual({ kind: 'not_found' });
  });

  it('loads the host entry and its snapshot', async () => {
    const bucket = fakeSource();
    bucket.putHost(entryFixture());
    bucket.putSnapshot(1);
    const result = await createSiteLoader({ source: bucket.source }).lookup(HOST);
    expect(result.kind).toBe('site');
    if (result.kind === 'site') {
      expect(result.snapshot.versionNumber).toBe(1);
      expect(result.entry.canonicalOrigin).toBe('https://www.sunrise.example');
    }
  });

  it('reads the host again only after the interval, then shows the new version', async () => {
    const bucket = fakeSource();
    const time = clock();
    bucket.putHost(entryFixture());
    bucket.putSnapshot(1);
    const loader = createSiteLoader({ source: bucket.source, now: time.now, hostTtlMs: 15_000 });
    await loader.lookup(HOST);
    const readsAfterFirst = bucket.state.reads;
    await loader.lookup(HOST);
    expect(bucket.state.reads).toBe(readsAfterFirst);

    bucket.putSnapshot(2);
    bucket.putHost(entryFixture({ versionNumber: 2 }));
    time.advance(10_000);
    const stillOld = await loader.lookup(HOST);
    expect(stillOld.kind === 'site' && stillOld.snapshot.versionNumber).toBe(1);
    time.advance(6_000);
    const fresh = await loader.lookup(HOST);
    expect(fresh.kind === 'site' && fresh.snapshot.versionNumber).toBe(2);
  });

  it('reads each host once while several requests wait for it', async () => {
    const bucket = fakeSource();
    bucket.putHost(entryFixture());
    bucket.putSnapshot(1);
    const loader = createSiteLoader({ source: bucket.source });
    await Promise.all([loader.lookup(HOST), loader.lookup(HOST), loader.lookup(HOST)]);
    expect(bucket.state.reads).toBe(2);
  });

  it('keeps serving the last good version while storage is down', async () => {
    const bucket = fakeSource();
    const time = clock();
    bucket.putHost(entryFixture());
    bucket.putSnapshot(1);
    const loader = createSiteLoader({ source: bucket.source, now: time.now, hostTtlMs: 1_000 });
    await loader.lookup(HOST);
    bucket.state.failing = true;
    time.advance(5_000);
    const result = await loader.lookup(HOST);
    expect(result.kind === 'site' && result.snapshot.versionNumber).toBe(1);
  });

  it('answers unavailable when storage is down and nothing was loaded yet', async () => {
    const bucket = fakeSource();
    bucket.state.failing = true;
    expect(await createSiteLoader({ source: bucket.source }).lookup(HOST)).toEqual({
      kind: 'unavailable',
    });
  });

  it('keeps the last good version when a new snapshot does not parse', async () => {
    const bucket = fakeSource();
    const time = clock();
    bucket.putHost(entryFixture());
    bucket.putSnapshot(1);
    const loader = createSiteLoader({ source: bucket.source, now: time.now, hostTtlMs: 1_000 });
    await loader.lookup(HOST);
    bucket.putRaw(
      `sites/${SITE_ID}/versions/2.json`,
      encode({ schemaVersion: 1, siteId: SITE_ID }),
    );
    bucket.putHost(entryFixture({ versionNumber: 2 }));
    time.advance(2_000);
    const result = await loader.lookup(HOST);
    expect(result.kind === 'site' && result.snapshot.versionNumber).toBe(1);
  });

  it('keeps the last good entry when a new entry does not parse', async () => {
    const bucket = fakeSource();
    const time = clock();
    bucket.putHost(entryFixture());
    bucket.putSnapshot(1);
    const loader = createSiteLoader({ source: bucket.source, now: time.now, hostTtlMs: 1_000 });
    await loader.lookup(HOST);
    bucket.putRaw(`hosts/${HOST}.json`, new TextEncoder().encode('{not json'));
    time.advance(2_000);
    expect((await loader.lookup(HOST)).kind).toBe('site');
  });

  it('refuses an entry stored under another host, and a snapshot of another site or version', async () => {
    const bucket = fakeSource();
    bucket.putHost(entryFixture({ host: 'victim.example.com' }));
    bucket.putSnapshot(1);
    expect((await createSiteLoader({ source: bucket.source }).lookup(HOST)).kind).toBe(
      'unavailable',
    );

    const second = fakeSource();
    second.putHost(entryFixture());
    second.putSnapshot(1, snapshotFixture(7));
    expect((await createSiteLoader({ source: second.source }).lookup(HOST)).kind).toBe(
      'unavailable',
    );
  });

  it('takes a site offline once its host entry is removed', async () => {
    const bucket = fakeSource();
    const time = clock();
    bucket.putHost(entryFixture());
    bucket.putSnapshot(1);
    const loader = createSiteLoader({ source: bucket.source, now: time.now, hostTtlMs: 1_000 });
    await loader.lookup(HOST);
    bucket.deleteHost();
    time.advance(2_000);
    expect(await loader.lookup(HOST)).toEqual({ kind: 'not_found' });
  });

  it('refuses an object over the size limit', async () => {
    const bucket = fakeSource();
    bucket.putHost(entryFixture());
    bucket.putSnapshot(1);
    const loader = createSiteLoader({ source: bucket.source, maxBytes: 200 });
    expect((await loader.lookup(HOST)).kind).toBe('unavailable');
  });
});
