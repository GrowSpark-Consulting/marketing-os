import { describe, expect, it } from 'vitest';
import { createDatabaseProbe } from './index.js';

describe('createDatabaseProbe', () => {
  it('rejects quickly when the database is unreachable', async () => {
    // Port 1 on loopback is never a PostgreSQL server.
    const probe = createDatabaseProbe('postgresql://user:pw@127.0.0.1:1/none', { timeoutMs: 500 });
    const started = Date.now();
    await expect(probe.check()).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2000);
    await probe.close();
  });
});
