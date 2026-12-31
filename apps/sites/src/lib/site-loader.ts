/**
 * Finds what a host shows: its host map entry, then the snapshot it names (contracts `snapshot.ts`). Reads only the
 * sites-published bucket through `@marketing-os/storage`, never our API, so a site stays up while the app is down.
 *
 * Caching (Week 4 plan day 25, "caching and refresh after publish"):
 * - A host entry is read again after `hostTtlMs`, so a publish or a rollback shows within that time. A publish writes the
 *   snapshot first and the host entry last, so a new entry always names a snapshot that exists.
 * - A snapshot never changes once written (`sites/{siteId}/versions/{n}.json`), so it is kept until pushed out by newer ones.
 * - When storage fails or a new entry or snapshot does not parse, the last good one keeps being served (review P5).
 *   With nothing good yet, the answer is `unavailable`, never another site.
 */
import {
  hostMapEntrySchema,
  siteSnapshotSchema,
  type HostMapEntry,
  type SiteSnapshot,
} from '@marketing-os/contracts';

/** What the loader reads; `SitesPublishedReader` of `@marketing-os/storage` fits it. */
export interface SnapshotSource {
  getHost(host: string): Promise<Uint8Array | null>;
  getSnapshot(siteId: string, versionNumber: number): Promise<Uint8Array | null>;
}

export type SiteLookup =
  | { kind: 'site'; entry: HostMapEntry; snapshot: SiteSnapshot }
  | { kind: 'not_found' }
  | { kind: 'unavailable' };

export interface SiteLoaderOptions {
  /** Undefined: the renderer is not set up (no bucket or key); every host is `unavailable`. */
  source: SnapshotSource | undefined;
  now?: () => number;
  /** How long a host entry is used before it is read again. */
  hostTtlMs?: number;
  /** How many hosts and snapshots are kept in memory. */
  maxHosts?: number;
  maxSnapshots?: number;
  /** Larger objects are refused (a snapshot of 50 pages is far below this). */
  maxBytes?: number;
}

export const SITE_LOADER_DEFAULTS = Object.freeze({
  hostTtlMs: 15_000,
  maxHosts: 5_000,
  maxSnapshots: 200,
  maxBytes: 5 * 1024 * 1024,
});

interface HostCacheItem {
  /** null: the host is not in the map. */
  entry: HostMapEntry | null;
  fetchedAt: number;
}

class InvalidObjectError extends Error {}

function parseJson<T>(bytes: Uint8Array, maxBytes: number, parse: (value: unknown) => T): T {
  if (bytes.byteLength > maxBytes) throw new InvalidObjectError('too large');
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new InvalidObjectError('not JSON');
  }
  return parse(value);
}

/** A map that forgets the entry used longest ago once it holds more than `max`. */
function remember<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done === true) break;
    map.delete(oldest.value);
  }
}

export interface SiteLoader {
  lookup(host: string): Promise<SiteLookup>;
}

export function createSiteLoader(options: SiteLoaderOptions): SiteLoader {
  const source = options.source;
  const now = options.now ?? Date.now;
  const hostTtlMs = options.hostTtlMs ?? SITE_LOADER_DEFAULTS.hostTtlMs;
  const maxHosts = options.maxHosts ?? SITE_LOADER_DEFAULTS.maxHosts;
  const maxSnapshots = options.maxSnapshots ?? SITE_LOADER_DEFAULTS.maxSnapshots;
  const maxBytes = options.maxBytes ?? SITE_LOADER_DEFAULTS.maxBytes;

  const hosts = new Map<string, HostCacheItem>();
  const hostReads = new Map<string, Promise<HostCacheItem | undefined>>();
  const snapshots = new Map<string, SiteSnapshot>();
  const snapshotReads = new Map<string, Promise<SiteSnapshot | null | undefined>>();
  /** The last snapshot served per host, for when the one a new entry names cannot be read. */
  const lastGood = new Map<string, { entry: HostMapEntry; snapshot: SiteSnapshot }>();

  /** The fresh entry, or undefined when it could not be read or parsed. */
  async function readHost(src: SnapshotSource, host: string): Promise<HostCacheItem | undefined> {
    try {
      const bytes = await src.getHost(host);
      if (bytes === null) return { entry: null, fetchedAt: now() };
      const entry = parseJson(bytes, maxBytes, (value) => hostMapEntrySchema.parse(value));
      // An entry stored under another host's key is not this host's.
      if (entry.host !== host) return undefined;
      return { entry, fetchedAt: now() };
    } catch {
      return undefined;
    }
  }

  async function hostEntry(src: SnapshotSource, host: string): Promise<HostCacheItem | undefined> {
    const cached = hosts.get(host);
    if (cached !== undefined && now() - cached.fetchedAt < hostTtlMs) return cached;
    let pending = hostReads.get(host);
    if (pending === undefined) {
      pending = readHost(src, host).finally(() => hostReads.delete(host));
      hostReads.set(host, pending);
    }
    const fresh = await pending;
    if (fresh !== undefined) {
      remember(hosts, host, fresh, maxHosts);
      return fresh;
    }
    // Could not read it: keep using what we had, and try again after the next interval.
    if (cached !== undefined) {
      const kept = { entry: cached.entry, fetchedAt: now() };
      remember(hosts, host, kept, maxHosts);
      return kept;
    }
    return undefined;
  }

  /** The snapshot, null when it does not exist, undefined when it could not be read or parsed. */
  async function snapshotOf(src: SnapshotSource, entry: HostMapEntry) {
    const key = `${entry.siteId}/${String(entry.versionNumber)}`;
    const cached = snapshots.get(key);
    if (cached !== undefined) return cached;
    let pending = snapshotReads.get(key);
    if (pending === undefined) {
      pending = (async () => {
        try {
          const bytes = await src.getSnapshot(entry.siteId, entry.versionNumber);
          if (bytes === null) return null;
          const snapshot = parseJson(bytes, maxBytes, (value) => siteSnapshotSchema.parse(value));
          if (snapshot.siteId !== entry.siteId || snapshot.versionNumber !== entry.versionNumber) {
            return undefined;
          }
          return snapshot;
        } catch {
          return undefined;
        }
      })().finally(() => snapshotReads.delete(key));
      snapshotReads.set(key, pending);
    }
    const snapshot = await pending;
    if (snapshot !== null && snapshot !== undefined)
      remember(snapshots, key, snapshot, maxSnapshots);
    return snapshot;
  }

  return {
    async lookup(host) {
      if (source === undefined) return { kind: 'unavailable' };
      const item = await hostEntry(source, host);
      if (item === undefined) {
        const previous = lastGood.get(host);
        return previous === undefined ? { kind: 'unavailable' } : { kind: 'site', ...previous };
      }
      if (item.entry === null) {
        lastGood.delete(host);
        return { kind: 'not_found' };
      }
      const entry = item.entry;
      const snapshot = await snapshotOf(source, entry);
      if (snapshot !== null && snapshot !== undefined) {
        remember(lastGood, host, { entry, snapshot }, maxHosts);
        return { kind: 'site', entry, snapshot };
      }
      const previous = lastGood.get(host);
      if (previous !== undefined && previous.entry.siteId === entry.siteId) {
        return { kind: 'site', ...previous };
      }
      return { kind: 'unavailable' };
    },
  };
}
