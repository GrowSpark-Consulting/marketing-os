import { describe, expect, it } from 'vitest';
import { StorageConfigError, storageConfigFromEnv } from './config.js';

const full = {
  STORAGE_ENDPOINT: 'http://localhost:9100',
  STORAGE_REGION: 'us-east-1',
  STORAGE_ACCESS_KEY_ID: 'key-id',
  STORAGE_SECRET_ACCESS_KEY: 'very-secret-value',
  STORAGE_PRIVATE_BUCKET: 'growspark-local-files-private',
  STORAGE_PUBLIC_BUCKET: 'growspark-local-media-public',
  STORAGE_TEMP_BUCKET: 'growspark-local-files-temp',
  STORAGE_PUBLIC_BASE_URL: 'http://localhost:9100/growspark-local-media-public/',
};

describe('storage configuration (D20 item 8)', () => {
  it('is optional: no endpoint means no storage', () => {
    expect(storageConfigFromEnv({})).toBeUndefined();
    expect(storageConfigFromEnv({ STORAGE_ENDPOINT: '' })).toBeUndefined();
    // Bucket names alone (without the endpoint) still mean "no storage": file routes answer 503.
    expect(storageConfigFromEnv({ STORAGE_TEMP_BUCKET: 'x-files-temp' })).toBeUndefined();
  });

  it('reads a full configuration and trims the public address', () => {
    expect(storageConfigFromEnv(full)).toMatchObject({
      endpoint: 'http://localhost:9100',
      tempBucket: 'growspark-local-files-temp',
      publicBaseUrl: 'http://localhost:9100/growspark-local-media-public',
    });
  });

  it('refuses an incomplete set without ever printing the secret', () => {
    const missing = { ...full, STORAGE_PRIVATE_BUCKET: '' };
    expect(() => storageConfigFromEnv(missing)).toThrow(StorageConfigError);
    const same = { ...full, STORAGE_PUBLIC_BUCKET: full.STORAGE_PRIVATE_BUCKET };
    expect(() => storageConfigFromEnv(same)).toThrow(/must differ/);
    // files-temp follows the all-or-none rule: required with STORAGE_ENDPOINT, distinct.
    expect(() => storageConfigFromEnv({ ...full, STORAGE_TEMP_BUCKET: '' })).toThrow(
      /STORAGE_TEMP_BUCKET is required/,
    );
    expect(() =>
      storageConfigFromEnv({ ...full, STORAGE_TEMP_BUCKET: full.STORAGE_PRIVATE_BUCKET }),
    ).toThrow(/must differ/);
    // sites-published is optional for now, and distinct when set.
    expect(
      storageConfigFromEnv({ ...full, STORAGE_SITES_BUCKET: 'x-sites-published' })?.sitesBucket,
    ).toBe('x-sites-published');
    expect(() =>
      storageConfigFromEnv({ ...full, STORAGE_SITES_BUCKET: full.STORAGE_TEMP_BUCKET }),
    ).toThrow(/must differ/);
    try {
      storageConfigFromEnv({ ...full, STORAGE_PUBLIC_BASE_URL: 'nope' });
    } catch (error) {
      expect(String(error)).not.toContain('very-secret-value');
    }
  });
});
