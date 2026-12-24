import { createLogger, type TenantDatabase } from '@marketing-os/core';
import type { TenantClient } from '@marketing-os/db';
import { runJob } from '@marketing-os/queue';
import type { Storage, StorageKey } from '@marketing-os/storage';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { MEDIA_FAILURES, mediaProcessHandler } from './process.js';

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
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  } as unknown as TenantClient;
  const database = {
    forBusiness: () => db,
    businessStatus: () => Promise.resolve('active' as const),
  } as unknown as TenantDatabase;
  return { database, update, create };
}

const publicKey = (name: string) => `businesses/${BUSINESS_ID}/media/${MEDIA_ID}/${name}`;
const pixels = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 20, g: 120, b: 200 } } });

async function process(
  file: Uint8Array,
  contentType: string,
  options: { attemptsMade?: number; storage?: Partial<Storage> } = {},
) {
  const files = new Map<string, Uint8Array>([[INCOMING_KEY, file]]);
  const { database, update, create } = fakeDatabase({
    id: MEDIA_ID,
    businessId: BUSINESS_ID,
    kind: contentType.startsWith('video/') ? 'video' : 'image',
    status: 'processing',
    fileName: 'asha at home.jpg',
    contentType,
    storageKey: INCOMING_KEY,
  });
  const result = runJob(
    mediaProcessHandler({ storage: { ...memoryStorage(files), ...options.storage } }),
    {
      id: 'job-1',
      name: 'media.process',
      attemptsMade: options.attemptsMade ?? 0,
      maxAttempts: 3,
      data: { businessId: BUSINESS_ID, correlationId: 'corr-1', mediaId: MEDIA_ID },
    },
    {
      database,
      logger: createLogger({ level: 'silent' }),
      errorReporter: { enabled: false, captureException: () => {}, close: async () => {} },
    },
  );
  const settled = await result.then(
    (value: unknown) => ({ value, error: undefined }),
    (error: unknown) => ({ value: undefined, error }),
  );
  const saved = update.mock.calls.at(-1)?.[0] as { data: Record<string, unknown> } | undefined;
  return { ...settled, files, saved: saved?.data, activity: JSON.stringify(create.mock.calls) };
}

const fileAt = (files: Map<string, Uint8Array>, key: string): Uint8Array => {
  const data = files.get(key);
  if (!data) throw new Error(`missing ${key}`);
  return data;
};

describe('mediaProcessHandler', () => {
  it('writes a clean original and a 320 px WebP thumbnail, and deletes the upload', async () => {
    const png = await pixels(640, 480)
      .withExif({ IFD0: { Copyright: 'Secret GPS' } })
      .png()
      .toBuffer();
    const { value, files, saved, activity } = await process(png, 'image/png');

    expect(value).toEqual({ status: 'ready' });
    expect([...files.keys()].sort()).toEqual([
      publicKey('original.png'),
      publicKey('thumb-320.webp'),
    ]);
    expect((await sharp(fileAt(files, publicKey('original.png'))).metadata()).exif).toBeUndefined();
    expect(await sharp(fileAt(files, publicKey('thumb-320.webp'))).metadata()).toMatchObject({
      format: 'webp',
      width: 320,
    });
    expect(saved).toEqual({
      status: 'ready',
      storageKey: publicKey('original.png'),
      thumbnailKey: publicKey('thumb-320.webp'),
      width: 640,
      height: 480,
      failureReason: null,
    });
    expect(activity).toContain('media.processed');
    expect(activity).not.toContain('asha');
  });

  it('turns a phone photo upright before its orientation tag is dropped, GPS included', async () => {
    const photo = await pixels(400, 300)
      .withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '12/1 58/1 17/1' } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect(await sharp(photo).metadata()).toMatchObject({ width: 400, orientation: 6 });

    const { files, saved } = await process(photo, 'image/jpeg');
    expect(saved).toMatchObject({ width: 300, height: 400 });
    const meta = await sharp(fileAt(files, publicKey('original.jpg'))).metadata();
    expect(meta).toMatchObject({ width: 300, height: 400 });
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });

  it.each([
    ['image/gif', 'original.gif'],
    ['image/webp', 'original.webp'],
  ])('keeps every frame of an animated %s; the thumbnail is still', async (type, name) => {
    const frames = await Promise.all(
      ['#ff0000', '#00ff00', '#0000ff'].map((background) =>
        sharp({ create: { width: 40, height: 30, channels: 3, background } })
          .png()
          .toBuffer(),
      ),
    );
    const joined = sharp(frames, { join: { animated: true } });
    const file = await (type === 'image/gif' ? joined.gif() : joined.webp()).toBuffer();

    const { value, files, saved } = await process(file, type);
    expect(value).toEqual({ status: 'ready' });
    expect(saved).toMatchObject({ width: 40, height: 30 });
    expect((await sharp(fileAt(files, publicKey(name))).metadata()).pages).toBe(3);
    const thumb = await sharp(fileAt(files, publicKey('thumb-320.webp'))).metadata();
    expect(thumb.pages ?? 1).toBe(1);
  });

  it('clears the metadata of an MP4 and leaves it without a thumbnail', async () => {
    const box = (type: string, body: Buffer) => {
      const header = Buffer.alloc(8);
      header.writeUInt32BE(body.length + 8, 0);
      header.write(type, 4, 'latin1');
      return Buffer.concat([header, body]);
    };
    const video = Buffer.concat([
      box('ftyp', Buffer.from('isom\0\0\0\0isom')),
      box('moov', box('udta', Buffer.from('+12.9716+077.5946/'))),
      box('mdat', Buffer.from('samples')),
    ]);
    const { value, files, saved } = await process(video, 'video/mp4');
    expect(value).toEqual({ status: 'ready' });
    expect(saved).toMatchObject({ status: 'ready', thumbnailKey: null });
    const stored = Buffer.from(fileAt(files, publicKey('original.mp4'))).toString('latin1');
    expect(stored).not.toContain('+12.9716');
    expect(stored).toContain('samples');
  });

  it('fails a PDF renamed to PNG: nothing public, the upload deleted, no file name logged', async () => {
    const { value, files, saved, activity } = await process(
      Buffer.from('%PDF-1.4\n%fake-pdf-payload'),
      'image/png',
    );
    expect(value).toEqual({ status: 'failed' });
    expect(files.size).toBe(0);
    expect(saved).toEqual({
      status: 'failed',
      failureReason: 'The file contents do not match the declared file type.',
    });
    expect(activity).toContain('application/pdf');
    expect(activity).not.toContain('asha');
  });

  it('fails a damaged image at once instead of leaving it in processing', async () => {
    const jpeg = await pixels(300, 200).jpeg().toBuffer();
    const { value, files, saved } = await process(
      Buffer.concat([jpeg.subarray(0, 40), Buffer.alloc(200, 7)]),
      'image/jpeg',
    );
    expect(value).toEqual({ status: 'failed' });
    expect(files.size).toBe(0);
    expect(saved).toMatchObject({ status: 'failed', failureReason: MEDIA_FAILURES.unreadable });
  });

  it('retries a storage outage and fails the item only on the last attempt', async () => {
    const png = await pixels(20, 20).png().toBuffer();
    const storage = { write: () => Promise.reject(new Error('storage is down')) };
    const first = await process(png, 'image/png', { storage });
    expect(first.error).toBeInstanceOf(Error);
    expect(first.saved).toBeUndefined();
    expect(first.files.has(INCOMING_KEY)).toBe(true);

    const last = await process(png, 'image/png', { storage, attemptsMade: 2 });
    expect(last.error).toBeInstanceOf(Error);
    expect(last.saved).toEqual({ status: 'failed', failureReason: MEDIA_FAILURES.not_processed });
  });
});
