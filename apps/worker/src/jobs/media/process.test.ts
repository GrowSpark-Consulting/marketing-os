import { createLogger, type TenantDatabase } from '@marketing-os/core';
import type { TenantClient } from '@marketing-os/db';
import { runJob } from '@marketing-os/queue';
import type { Storage, StorageKey } from '@marketing-os/storage';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { mediaProcessHandler } from './process.js';

const BUSINESS_ID = '01950000-0000-7000-8000-000000000001';
const MEDIA_ID = '01950000-0000-7000-8000-000000000002';
const INCOMING_KEY = `businesses/${BUSINESS_ID}/media-incoming/${MEDIA_ID}/incoming` as StorageKey;

function memoryStorage(files: Map<string, Uint8Array>): Storage {
  return {
    createUpload: vi.fn(),
    confirmUpload: vi.fn(),
    createDownload: vi.fn(),
    publicUrl: (key) => `https://media.example.test/${key}`,
    head: vi.fn(),
    readHead: (key, bytes) => {
      const data = files.get(key);
      if (!data) return Promise.reject(new Error(`missing ${key}`));
      return Promise.resolve(data.subarray(0, bytes));
    },
    read: (key) => {
      const data = files.get(key);
      if (!data) return Promise.reject(new Error(`missing ${key}`));
      return Promise.resolve(data);
    },
    write: ({ area, objectId, name }, body) => {
      const key = `businesses/${BUSINESS_ID}/${area}/${objectId}/${name}` as StorageKey;
      files.set(key, body);
      return Promise.resolve(key);
    },
    copy: (from, to) => {
      const data = files.get(from);
      if (!data) return Promise.reject(new Error(`missing ${from}`));
      const key = `businesses/${BUSINESS_ID}/${to.area}/${to.objectId}/${to.name}` as StorageKey;
      files.set(key, data);
      return Promise.resolve(key);
    },
    delete: (key) => {
      files.delete(key);
      return Promise.resolve();
    },
    deleteObject: vi.fn(),
  };
}

function fakeDatabase(asset: Record<string, unknown> | null) {
  const update = vi.fn().mockResolvedValue({});
  const create = vi.fn().mockResolvedValue({});
  const db = {
    business: {
      findFirst: vi.fn().mockResolvedValue({ status: 'active' }),
    },
    mediaAsset: {
      findFirst: vi.fn().mockResolvedValue(asset),
      update,
    },
    activityLog: { create },
  } as unknown as TenantClient;
  const database = {
    forBusiness: () => db,
    businessStatus: () => Promise.resolve('active' as const),
  } as unknown as TenantDatabase;
  return { database, update, create };
}

describe('mediaProcessHandler', () => {
  it('processes a valid image, generates a 320px WebP thumbnail, strips EXIF, and deletes incoming', async () => {
    const pngWithExif = await sharp({
      create: { width: 640, height: 480, channels: 3, background: { r: 20, g: 120, b: 200 } },
    })
      .withExif({ IFD0: { Copyright: 'Secret GPS' } })
      .png()
      .toBuffer();

    const files = new Map<string, Uint8Array>([[INCOMING_KEY, pngWithExif]]);
    const storage = memoryStorage(files);
    const { database, update } = fakeDatabase({
      id: MEDIA_ID,
      businessId: BUSINESS_ID,
      kind: 'image',
      status: 'processing',
      fileName: 'photo.png',
      contentType: 'image/png',
      storageKey: INCOMING_KEY,
    });

    const handler = mediaProcessHandler({ storage });
    const result = await runJob(
      handler,
      {
        id: 'job-1',
        name: 'media.process',
        attemptsMade: 0,
        maxAttempts: 3,
        data: { businessId: BUSINESS_ID, correlationId: 'corr-1', mediaId: MEDIA_ID },
      },
      {
        database,
        logger: createLogger({ level: 'silent' }),
        errorReporter: { enabled: false, captureException: () => {}, close: async () => {} },
      },
    );

    expect(result).toEqual({ status: 'ready' });
    expect(files.has(INCOMING_KEY)).toBe(false);

    const publicKey = `businesses/${BUSINESS_ID}/media/${MEDIA_ID}/original.png`;
    const thumbKey = `businesses/${BUSINESS_ID}/media/${MEDIA_ID}/thumb-320.webp`;
    expect(files.has(publicKey)).toBe(true);
    expect(files.has(thumbKey)).toBe(true);

    const fileAt = (key: string): Uint8Array => {
      const data = files.get(key);
      if (!data) throw new Error(`missing ${key}`);
      return data;
    };
    const publicMeta = await sharp(fileAt(publicKey)).metadata();
    expect(publicMeta.exif).toBeUndefined();
    const thumbMeta = await sharp(fileAt(thumbKey)).metadata();
    expect(thumbMeta.format).toBe('webp');
    expect(thumbMeta.width).toBe(320);

    expect(update).toHaveBeenCalledWith({
      where: { id: MEDIA_ID },
      data: expect.objectContaining({
        status: 'ready',
        storageKey: publicKey,
        thumbnailKey: thumbKey,
        width: 640,
        height: 480,
      }) as unknown,
    });
  });

  it('marks a renamed PDF-as-PNG as failed, never writes to public, and deletes incoming', async () => {
    const pdfBytes = Buffer.from('%PDF-1.4\n%fake-pdf-payload');
    const files = new Map<string, Uint8Array>([[INCOMING_KEY, pdfBytes]]);
    const storage = memoryStorage(files);
    const { database, update } = fakeDatabase({
      id: MEDIA_ID,
      businessId: BUSINESS_ID,
      kind: 'image',
      status: 'processing',
      fileName: 'fake.png',
      contentType: 'image/png',
      storageKey: INCOMING_KEY,
    });

    const handler = mediaProcessHandler({ storage });
    const result = await runJob(
      handler,
      {
        id: 'job-2',
        name: 'media.process',
        attemptsMade: 0,
        maxAttempts: 3,
        data: { businessId: BUSINESS_ID, correlationId: 'corr-2', mediaId: MEDIA_ID },
      },
      {
        database,
        logger: createLogger({ level: 'silent' }),
        errorReporter: { enabled: false, captureException: () => {}, close: async () => {} },
      },
    );

    expect(result).toEqual({ status: 'failed' });
    expect(files.size).toBe(0);
    expect(update).toHaveBeenCalledWith({
      where: { id: MEDIA_ID },
      data: {
        status: 'failed',
        failureReason: 'The file contents do not match the declared file type.',
      },
    });
  });
});
