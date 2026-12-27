/**
 * A small in-memory cache with an age limit and a size limit (day 17: Meta's targeting search, D26).
 * Per process: another API instance only asks Meta once more. Callers put the business ID in the key.
 */
export interface TtlCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
}

export function createTtlCache<T>(options: {
  ttlMs: number;
  maxEntries: number;
  now: () => Date;
}): TtlCache<T> {
  const entries = new Map<string, { value: T; until: number }>();
  return {
    get(key) {
      const entry = entries.get(key);
      if (entry === undefined) return undefined;
      if (entry.until <= options.now().getTime()) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, { value, until: options.now().getTime() + options.ttlMs });
      // Map keeps insertion order: the oldest goes first.
      while (entries.size > options.maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
  };
}
