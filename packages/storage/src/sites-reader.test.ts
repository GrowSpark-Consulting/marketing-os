import { describe, expect, it } from 'vitest';
import { createSitesPublishedReader, sitesReaderConfigFromEnv } from './index.js';

const ENV = {
  STORAGE_ENDPOINT: 'http://127.0.0.1:1',
  STORAGE_REGION: 'auto',
  STORAGE_SITES_BUCKET: 'sites-published',
  SITES_READ_ACCESS_KEY_ID: 'reader',
  SITES_READ_SECRET_ACCESS_KEY: 'reader-secret',
};

describe('site renderer storage', () => {
  it('reads its own key and the sites bucket from the environment', () => {
    expect(sitesReaderConfigFromEnv(ENV)).toEqual({
      endpoint: 'http://127.0.0.1:1',
      region: 'auto',
      bucket: 'sites-published',
      accessKeyId: 'reader',
      secretAccessKey: 'reader-secret',
    });
  });

  it('is not set up when any value is missing or the endpoint is not an address', () => {
    for (const name of Object.keys(ENV)) {
      expect(sitesReaderConfigFromEnv({ ...ENV, [name]: '' })).toBeUndefined();
    }
    expect(
      sitesReaderConfigFromEnv({ ...ENV, STORAGE_ENDPOINT: 'r2.example.com' }),
    ).toBeUndefined();
    // The API's own key is never used in its place.
    expect(
      sitesReaderConfigFromEnv({
        ...ENV,
        SITES_READ_ACCESS_KEY_ID: undefined,
        STORAGE_ACCESS_KEY_ID: 'api',
      }),
    ).toBeUndefined();
  });

  it('does not ask storage for a host that is not in the stored form', async () => {
    const config = sitesReaderConfigFromEnv(ENV);
    if (config === undefined) throw new Error('config');
    const reader = createSitesPublishedReader(config);
    // Port 1 refuses connections, so a request would fail rather than answer null.
    await expect(reader.getHost('../sites/x')).resolves.toBeNull();
    await expect(reader.getHost('Shop.Example.com')).resolves.toBeNull();
  });
});
