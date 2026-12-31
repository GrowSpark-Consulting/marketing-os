/**
 * Vitest `setupFiles` of every package whose tests use the database: when a test file is done, the businesses and users it
 * created are deleted. Vitest runs `afterAll` hooks last-defined first, so this one runs after the file's own.
 */
import { afterAll } from 'vitest';
import { eraseCreated, localTestUrl, withClient } from './erase.js';
import { created, watchInserts } from './registry.js';

watchInserts();

afterAll(async () => {
  const { businesses, users } = created();
  const url = localTestUrl();
  if (url === null || businesses.size + users.size === 0) return;
  await withClient(url, (client) =>
    eraseCreated(client, { businesses: [...businesses], users: [...users] }),
  );
}, 120_000);
