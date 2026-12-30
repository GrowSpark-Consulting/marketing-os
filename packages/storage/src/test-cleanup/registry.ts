/** The businesses this test file created: the same set as packages/db/src/test-cleanup/registry.ts. */
const KEY = Symbol.for('marketing-os.test-created');

export function testBusinesses(): Set<string> {
  const store = globalThis as unknown as Record<
    symbol,
    { businesses: Set<string>; users: Set<string> } | undefined
  >;
  store[KEY] ??= { businesses: new Set(), users: new Set() };
  return store[KEY].businesses;
}
