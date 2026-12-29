import { createLogger, type TenantDatabase } from '@marketing-os/core';
import type { TenantClient } from '@marketing-os/db';
import { runJob } from '@marketing-os/queue';
import type { RangeStorage, Storage, StorageKey } from '@marketing-os/storage';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { MEDIA_FAILURES, mediaProcessHandler } from './process.js';

const BUSINESS_ID = '01950000-0000-7000-8000-000000000001';
const MEDIA_ID = '01950000-0000-7000-8000-000000000002';
const INCOMING_KEY = `businesses/${BUSINESS_ID}/media-incoming/${MEDIA_ID}/incoming` as StorageKey;

type FileStorage = Storage & RangeStorage;

function memoryStorage(files: Map<string, Uint8Array>): FileStorage {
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
    readRange: (key, start, length) => {
      const data = files.get(key);
      if (!data) return Promise.reject(new Error(`missing ${key}`));
      return Promise.resolve(data.slice(start, start + length));
    },
    writePieces: async ({ area, objectId, name }, pieces) => {
      const key = `businesses/${BUSINESS_ID}/${area}/${objectId}/${name}` as StorageKey;
      const parts: Uint8Array[] = [];
      for await (const piece of pieces) parts.push(piece);
      files.set(key, Buffer.concat(parts));
      return key;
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
    deleteObject: (area, objectId) => {
      for (const key of files.keys()) {
        if (key.startsWith(`businesses/${BUSINESS_ID}/${area}/${objectId}/`)) files.delete(key);
      }
      return Promise.resolve();
    },
  };
}

/** `saved: 0`: another run, or the clean-up, has already ended the item. */
function fakeDatabase(asset: Record<string, unknown> | null, saved = 1) {
  const update = vi.fn().mockResolvedValue({ count: saved });
  const create = vi.fn().mockResolvedValue({});
  const db = {
    business: {
      findFirst: vi.fn().mockResolvedValue({ status: 'active' }),
    },
    mediaAsset: {
      findFirst: vi.fn().mockResolvedValue(asset),
      updateMany: update,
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
  options: {
    attemptsMade?: number;
    storage?: Partial<FileStorage>;
    sizeBytes?: number;
    saved?: number;
  } = {},
) {
  const files = new Map<string, Uint8Array>([[INCOMING_KEY, file]]);
  const { database, update, create } = fakeDatabase(
    {
      id: MEDIA_ID,
      businessId: BUSINESS_ID,
      kind: contentType.startsWith('video/') ? 'video' : 'image',
      status: 'processing',
      fileName: 'asha at home.jpg',
      contentType,
      sizeBytes: options.sizeBytes ?? file.byteLength,
      storageKey: INCOMING_KEY,
    },
    options.saved,
  );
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
  const saved = update.mock.calls.at(-1)?.[0] as
    { where: Record<string, unknown>; data: Record<string, unknown> } | undefined;
  // Never over what another run or the clean-up has decided.
  if (saved !== undefined) expect(saved.where).toEqual({ id: MEDIA_ID, status: 'processing' });
  return { ...settled, files, saved: saved?.data, activity: JSON.stringify(create.mock.calls) };
}

const box = (type: string, body: Buffer) => {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(body.length + 8, 0);
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, body]);
};
const phoneVideo = () =>
  Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0isom')),
    box('moov', box('udta', Buffer.from('+12.9716+077.5946/'))),
    box('mdat', Buffer.from('samples')),
  ]);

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
    const video = phoneVideo();
    const { value, files, saved } = await process(video, 'video/mp4');
    expect(value).toEqual({ status: 'ready' });
    expect(saved).toMatchObject({ status: 'ready', thumbnailKey: null });
    const stored = Buffer.from(fileAt(files, publicKey('original.mp4'))).toString('latin1');
    expect(stored).not.toContain('+12.9716');
    expect(stored).toContain('samples');
  });

  it('cleans a 200 MB video without ever holding it whole', async () => {
    const MB = 1024 * 1024;
    const SIZE = 200 * MB;
    // Phones write the index with the place at the end. The film in between is made as it is read.
    const ftyp = box('ftyp', Buffer.from('isom\0\0\0\0isom'));
    const moov = box('moov', box('udta', Buffer.from('+12.9716+077.5946/')));
    const film = Buffer.alloc(8);
    film.writeUInt32BE(SIZE - ftyp.length - moov.length, 0);
    film.write('mdat', 4, 'latin1');
    const start = Buffer.concat([ftyp, film]);
    const part = (from: number, length: number) => {
      const bytes = Buffer.alloc(Math.min(length, SIZE - from), 1);
      if (from < start.length) start.copy(bytes, 0, from);
      const moovAt = SIZE - moov.length;
      if (from + bytes.length > moovAt) {
        moov.copy(bytes, Math.max(moovAt - from, 0), Math.max(from - moovAt, 0));
      }
      return bytes;
    };
    // Read but not written yet, not the memory of the process: that depends on the garbage collector.
    const seen = { held: 0, mostHeld: 0, written: 0, end: '' };
    const hold = (bytes: Buffer) => {
      seen.held += bytes.length;
      seen.mostHeld = Math.max(seen.mostHeld, seen.held);
      return Promise.resolve(bytes);
    };
    const { value } = await process(start, 'video/mp4', {
      sizeBytes: SIZE,
      storage: {
        read: () => hold(part(0, SIZE)),
        write: () => Promise.resolve(publicKey('original.mp4') as StorageKey),
        readRange: (_key, from, length) => hold(part(from, length)),
        writePieces: async (_input, pieces) => {
          for await (const piece of pieces) {
            seen.held -= piece.byteLength;
            seen.written += piece.byteLength;
            seen.end = Buffer.from(piece.subarray(-60)).toString('latin1');
          }
          return publicKey('original.mp4') as StorageKey;
        },
      },
    });
    expect(value).toEqual({ status: 'ready' });
    expect(seen.mostHeld).toBeLessThan(8 * MB);
    expect(seen.written).toBe(SIZE);
    expect(seen.end).toContain('moov');
    expect(seen.end).not.toContain('+12.9716');
  });

  it('publishes the video it checked, also when the upload is replaced meanwhile', async () => {
    // The signed link still works for a while. Same size, but the place is somewhere else in the file.
    const [ftyp, moov, mdat] = [
      box('ftyp', Buffer.from('isom\0\0\0\0isom')),
      box('moov', box('udta', Buffer.from('+12.9716+077.5946/'))),
      box('mdat', Buffer.from('samples')),
    ];
    const other = Buffer.concat([ftyp, mdat, moov]);
    const files = new Map<string, Uint8Array>([[INCOMING_KEY, phoneVideo()]]);
    const storage = memoryStorage(files);
    const { value } = await process(phoneVideo(), 'video/mp4', {
      storage: {
        ...storage,
        readRange: async (key, start, length) => {
          const bytes = await storage.readRange(key, start, length);
          files.set(INCOMING_KEY, other);
          return bytes;
        },
      },
    });
    expect(value).toEqual({ status: 'ready' });
    const stored = Buffer.from(fileAt(files, publicKey('original.mp4'))).toString('latin1');
    expect(stored).not.toContain('+12.9716');
    expect(stored.endsWith('samples')).toBe(true);
    expect([...files.keys()]).toEqual([publicKey('original.mp4')]);
  });

  it('gives every run its own copy, so that two runs cannot disturb each other', async () => {
    const copies: string[] = [];
    for (let run = 0; run < 2; run += 1) {
      const files = new Map<string, Uint8Array>([[INCOMING_KEY, phoneVideo()]]);
      const storage = memoryStorage(files);
      await process(phoneVideo(), 'video/mp4', {
        storage: {
          ...storage,
          copy: (from, to) => {
            copies.push(to.name);
            return storage.copy(from, to);
          },
        },
      });
    }
    expect(copies).toHaveLength(2);
    expect(new Set(copies).size).toBe(2);
    for (const name of copies) expect(name).toMatch(/^checked-[0-9a-f-]{36}$/);
  });

  it('changes nothing when another run was first', async () => {
    const ready = await process(phoneVideo(), 'video/mp4', { saved: 0 });
    expect(ready.value).toEqual({ status: 'skipped' });
    expect(ready.activity).toBe('[]');

    // The first run has deleted the files this one still needs.
    const gone = await process(phoneVideo(), 'video/mp4', {
      saved: 0,
      attemptsMade: 2,
      storage: { readRange: () => Promise.reject(new Error('not found')) },
    });
    expect(gone.error).toBeInstanceOf(Error);
    expect(gone.activity).toBe('[]');
  });

  it('fails a damaged video at once: nothing public, the upload deleted', async () => {
    const { value, files, saved } = await process(phoneVideo().subarray(0, 50), 'video/mp4');
    expect(value).toEqual({ status: 'failed' });
    expect(files.size).toBe(0);
    expect(saved).toMatchObject({ status: 'failed', failureReason: MEDIA_FAILURES.unreadable });
  });

  it('retries when storage sends less of a video than asked for', async () => {
    const { error, files, saved } = await process(phoneVideo(), 'video/mp4', {
      storage: { readRange: () => Promise.resolve(new Uint8Array(3)) },
    });
    expect(error).toMatchObject({ message: 'SERVICE_UNAVAILABLE' });
    expect(saved).toBeUndefined();
    // Kept for the next try, without this run's copy; nothing public.
    expect([...files.keys()]).toEqual([INCOMING_KEY]);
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
