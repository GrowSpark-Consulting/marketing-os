import { describe, expect, it } from 'vitest';
import { StorageConfigError, storageConfigFromEnv } from './config.js';

const full = {
  STORAGE_ENDPOINT: 'http://localhost:9100',
  STORAGE_REGION: 'us-east-1',
  STORAGE_ACCESS_KEY_ID: 'key-id',
  STORAGE_SECRET_ACCESS_KEY: 'very-secret-value',
  STORAGE_PRIVATE_BUCKET: 'growspark-local-files-private',
  STORAGE_PUBLIC_BUCKET: 'growspark-local-media-public',
  STORAGE_PUBLIC_BASE_URL: 'http://localhost:9100/growspark-local-media-public/',
};

describe('storage configuration (D20 item 8)', () => {
  it('is optional: no endpoint means no storage', () => {
    expect(storageConfigFromEnv({})).toBeUndefined();
    expect(storageConfigFromEnv({ STORAGE_ENDPOINT: '' })).toBeUndefined();
  });

  it('reads a full configuration and trims the public address', () => {
    expect(storageConfigFromEnv(full)).toMatchObject({
      endpoint: 'http://localhost:9100',
      publicBaseUrl: 'http://localhost:9100/growspark-local-media-public',
    });
  });

  it('refuses an incomplete set without ever printing the secret', () => {
    const missing = { ...full, STORAGE_PRIVATE_BUCKET: '' };
    expect(() => storageConfigFromEnv(missing)).toThrow(StorageConfigError);
    const same = { ...full, STORAGE_PUBLIC_BUCKET: full.STORAGE_PRIVATE_BUCKET };
    expect(() => storageConfigFromEnv(same)).toThrow(/must differ/);
    try {
      storageConfigFromEnv({ ...full, STORAGE_PUBLIC_BASE_URL: 'nope' });
    } catch (error) {
      expect(String(error)).not.toContain('very-secret-value');
    }
  });
});
