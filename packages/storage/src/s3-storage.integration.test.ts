/**
 * packages/storage against real S3-compatible storage (MinIO from infra/docker-compose.yml; CI runs
 * the same image). Proves: presigned PUTs sign type and size, links expire, confirm checks the size,
 * private downloads are signed, public media is readable without signing, and one business can never
 * reach (sign, read, copy, delete) another business's object.
 */
import { randomUUID } from 'node:crypto';
import {
  GetBucketLifecycleConfigurationCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { BROCHURE_FILE_TYPES } from '@marketing-os/contracts';
import {
  InternalError,
  NotFoundError,
  runWithContext,
  ServiceUnavailableError,
  ValidationError,
  type TenantDatabase,
} from '@marketing-os/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { storageConfigFromEnv, type StorageConfig } from './config.js';
import { buildObjectKey, businessPrefixes } from './keys.js';
import { ensureLocalBuckets } from './local-setup.js';
import {
  contentDisposition,
  createS3Storage,
  createUnavailableStorage,
  WRITE_PIECE_BYTES,
} from './s3-storage.js';
import type { BusinessFilesStorage, RangeStorage, Storage } from './storage.js';
import { testBusinesses } from './test-cleanup/registry.js';

const config: StorageConfig | undefined = storageConfigFromEnv(process.env);
if (config === undefined) {
  throw new Error(
    'STORAGE_ENDPOINT is not set. Start Docker (pnpm infra:up) and copy .env.example.',
  );
}

// Storage never touches the database; the context only needs a business ID.
const noDatabase = { forBusiness: () => ({}) } as unknown as TenantDatabase;

const BUSINESS_A = randomUUID();
const BUSINESS_B = randomUUID();
// No database here that would show them to the clean-up.
for (const id of [BUSINESS_A, BUSINESS_B]) testBusinesses().add(id);

function as<T>(businessId: string, fn: () => Promise<T>): Promise<T> {
  return runWithContext(
    { requestId: `test-${randomUUID()}`, actorType: 'system', database: noDatabase, businessId },
    fn,
  );
}

let storage: Storage & RangeStorage & BusinessFilesStorage;
beforeAll(async () => {
  await ensureLocalBuckets(config);
  storage = createS3Storage({ config });
});

function rawClient(): S3Client {
  if (config === undefined) throw new Error('STORAGE_ENDPOINT is not set');
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    forcePathStyle: true,
  });
}

const PDF = new TextEncoder().encode('%PDF-1.7\nhello brochure\n%%EOF\n');

async function upload(businessId: string, body: Uint8Array = PDF) {
  const objectId = randomUUID();
  const created = await as(businessId, () =>
    storage.createUpload({
      area: 'brochures',
      objectId,
      name: 'original.pdf',
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
      allowed: BROCHURE_FILE_TYPES,
    }),
  );
  const response = await fetch(created.upload.url, {
    method: created.upload.method,
    headers: created.upload.headers,
    body: Buffer.from(body),
  });
  return { ...created, objectId, response };
}

describe('signed uploads (D20)', () => {
  it('signs a PUT the browser can use, with a server-chosen key and no checksum parameters', async () => {
    const { key, upload: link, response } = await upload(BUSINESS_A);
    expect(response.status).toBe(200);
    expect(key).toMatch(
      new RegExp(`^businesses/${BUSINESS_A}/brochures/[0-9a-f-]{36}/original\\.pdf$`),
    );
    const url = new URL(link.url);
    const signed = url.searchParams.get('X-Amz-SignedHeaders') ?? '';
    expect(signed.split(';')).toEqual(expect.arrayContaining(['content-length', 'content-type']));
    expect([...url.searchParams.keys()].some((name) => /checksum/i.test(name))).toBe(false);
    expect(link.headers).toEqual({ 'Content-Type': 'application/pdf' });
    const ttl = new Date(link.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(14 * 60 * 1000);
    expect(ttl).toBeLessThanOrEqual(15 * 60 * 1000);

    const info = await as(BUSINESS_A, () => storage.confirmUpload(key, PDF.byteLength));
    expect(info).toMatchObject({ key, bucket: 'private', sizeBytes: PDF.byteLength });
    const head = await as(BUSINESS_A, () => storage.readHead(key, 5));
    expect(new TextDecoder().decode(head)).toBe('%PDF-');
  });

  it('reads a file piece by piece, at most 8 MB at a time (day 22)', async () => {
    const { key } = await upload(BUSINESS_A);
    const read = (start: number, length: number) =>
      as(BUSINESS_A, async () =>
        new TextDecoder().decode(await storage.readRange(key, start, length)),
      );
    expect(await read(1, 3)).toBe('PDF');
    // Fewer at the end of the file.
    expect(await read(PDF.byteLength - 2, 100)).toBe('F\n');
    const tooMuch = 8 * 1024 * 1024 + 1;
    for (const [start, length] of [
      [-1, 1],
      [0, 0],
      [0.5, 1],
      [0, tooMuch],
    ] as const) {
      await expect(read(start, length)).rejects.toBeInstanceOf(InternalError);
    }
  });

  it('writes a large file piece by piece, with its type', async () => {
    const objectId = randomUUID();
    const whole = new Uint8Array(2 * WRITE_PIECE_BYTES + 7).map((_, i) => i % 251);
    // eslint-disable-next-line @typescript-eslint/require-await -- a source of pieces is async by contract
    async function* pieces() {
      for (let at = 0; at < whole.length; at += WRITE_PIECE_BYTES) {
        yield whole.subarray(at, at + WRITE_PIECE_BYTES);
      }
    }
    const key = await as(BUSINESS_A, () =>
      storage.writePieces(
        { area: 'media', objectId, name: 'original.mp4', contentType: 'video/mp4' },
        pieces(),
      ),
    );
    expect(key).toBe(`businesses/${BUSINESS_A}/media/${objectId}/original.mp4`);
    expect(await as(BUSINESS_A, () => storage.head(key))).toMatchObject({
      bucket: 'public',
      sizeBytes: whole.length,
      contentType: 'video/mp4',
    });
    const stored = await as(BUSINESS_A, () => storage.read(key));
    expect(Buffer.compare(stored, whole)).toBe(0);
    await as(BUSINESS_A, () => storage.delete(key));
  });

  it('refuses a file of another size or another type than declared', async () => {
    const bigger = new Uint8Array(PDF.byteLength + 10).fill(65);
    const { key, response } = await upload(BUSINESS_A, bigger);
    expect(response.status).toBe(403);
    expect(await as(BUSINESS_A, () => storage.confirmUpload(key, PDF.byteLength))).toBeNull();

    const created = await as(BUSINESS_A, () =>
      storage.createUpload({
        area: 'brochures',
        objectId: randomUUID(),
        name: 'original.pdf',
        contentType: 'application/pdf',
        sizeBytes: PDF.byteLength,
        allowed: BROCHURE_FILE_TYPES,
      }),
    );
    const wrongType = await fetch(created.upload.url, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/html' },
      body: Buffer.from(PDF),
    });
    expect(wrongType.status).toBe(403);
  });

  it('refuses an expired link', async () => {
    const past = createS3Storage({ config, now: () => new Date(Date.now() - 20 * 60 * 1000) });
    const created = await as(BUSINESS_A, () =>
      past.createUpload({
        area: 'brochures',
        objectId: randomUUID(),
        name: 'original.pdf',
        contentType: 'application/pdf',
        sizeBytes: PDF.byteLength,
        allowed: BROCHURE_FILE_TYPES,
      }),
    );
    const response = await fetch(created.upload.url, {
      method: 'PUT',
      headers: created.upload.headers,
      body: Buffer.from(PDF),
    });
    expect(response.status).toBe(403);
  });

  it('checks the declared type and size against the module list before signing', async () => {
    const ask = (contentType: string, sizeBytes: number) =>
      as(BUSINESS_A, () =>
        storage.createUpload({
          area: 'brochures',
          objectId: randomUUID(),
          name: 'original.pdf',
          contentType,
          sizeBytes,
          allowed: BROCHURE_FILE_TYPES,
        }),
      );
    await expect(ask('text/html', 10)).rejects.toBeInstanceOf(ValidationError);
    await expect(ask('application/pdf', 11 * 1024 * 1024)).rejects.toBeInstanceOf(ValidationError);
    await expect(ask('application/pdf', 0)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('downloads and public media (D20, D21)', () => {
  it('signs private downloads with the saved file name', async () => {
    const { key } = await upload(BUSINESS_A);
    const link = await as(BUSINESS_A, () =>
      storage.createDownload(key, { fileName: 'Price list ₹ 2026.pdf' }),
    );
    expect(link.fileName).toBe('Price list ₹ 2026.pdf');
    const response = await fetch(link.url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(
      contentDisposition('Price list ₹ 2026.pdf'),
    );
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF);
    // Without the signature the private object is not readable.
    const unsigned = new URL(link.url);
    unsigned.search = '';
    expect((await fetch(unsigned)).status).toBe(403);
  });

  it('serves public media from the public address; copy moves checked files there', async () => {
    const objectId = randomUUID();
    const incoming = await as(BUSINESS_A, () =>
      storage.write(
        { area: 'media-incoming', objectId, name: 'original.png', contentType: 'image/png' },
        new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      ),
    );
    const published = await as(BUSINESS_A, () =>
      storage.copy(incoming, { area: 'media', objectId, name: 'original.png' }),
    );
    const url = await as(BUSINESS_A, () =>
      Promise.resolve().then(() => storage.publicUrl(published)),
    );
    expect(url).toBe(`${config.publicBaseUrl}/${published}`);
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    );
    // A private area never gets a public URL, and its objects are not publicly readable.
    await expect(
      as(BUSINESS_A, () => Promise.resolve().then(() => storage.publicUrl(incoming))),
    ).rejects.toThrow();

    await as(BUSINESS_A, () => storage.deleteObject('media', objectId));
    await as(BUSINESS_A, () => storage.delete(incoming));
    expect(await as(BUSINESS_A, () => storage.head(published))).toBeNull();
    expect(await as(BUSINESS_A, () => storage.head(incoming))).toBeNull();
  });
});

describe('tenant isolation (CLAUDE.md rules 2-4)', () => {
  it("one business can never sign, read, copy or delete another business's object", async () => {
    const { key } = await upload(BUSINESS_A);
    const asB = <T>(fn: () => Promise<T>) => as(BUSINESS_B, fn);
    await expect(
      asB(() => storage.createDownload(key, { fileName: 'x.pdf' })),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(asB(() => storage.confirmUpload(key, PDF.byteLength))).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(asB(() => storage.head(key))).rejects.toBeInstanceOf(NotFoundError);
    await expect(asB(() => storage.readHead(key, 4))).rejects.toBeInstanceOf(NotFoundError);
    await expect(asB(() => storage.read(key))).rejects.toBeInstanceOf(NotFoundError);
    await expect(asB(() => storage.readRange(key, 0, 4))).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      asB(() => storage.copy(key, { area: 'brochures', objectId: randomUUID(), name: 'x.pdf' })),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(asB(() => storage.delete(key))).rejects.toBeInstanceOf(NotFoundError);
    // Traversal and malformed keys are refused the same way.
    for (const bad of [
      `businesses/${BUSINESS_B}/../${BUSINESS_A}/brochures/${randomUUID()}/original.pdf`,
      `businesses/${BUSINESS_B}/brochures/${randomUUID()}/original.pdf/../x`,
      key.replace(BUSINESS_A, BUSINESS_A.toUpperCase()),
    ]) {
      await expect(asB(() => storage.head(bad as typeof key))).rejects.toBeInstanceOf(
        NotFoundError,
      );
    }
    // B's own delete of the same object ID never reaches A's prefix.
    const objectId = key.split('/')[3] ?? '';
    await asB(() => storage.deleteObject('brochures', objectId));
    expect(await as(BUSINESS_A, () => storage.head(key))).not.toBeNull();
  });

  it('builds every key from the context, never from input', async () => {
    const objectId = randomUUID();
    const key = await as(BUSINESS_B, () =>
      storage.write(
        { area: 'exports', objectId, name: 'file.csv', contentType: 'text/csv' },
        new TextEncoder().encode('a,b\n'),
      ),
    );
    expect(key).toBe(
      buildObjectKey({ businessId: BUSINESS_B, area: 'exports', objectId, name: 'file.csv' }),
    );
    await as(BUSINESS_B, () => storage.delete(key));
  });
});

describe('files-temp bucket (imports, import reports, exports)', () => {
  it('writes temporary files to files-temp under {area}/businesses/{businessId}/', async () => {
    const client = rawClient();
    try {
      for (const area of ['imports', 'import-reports', 'exports'] as const) {
        const objectId = randomUUID();
        const key = await as(BUSINESS_A, () =>
          storage.write(
            { area, objectId, name: 'file.csv', contentType: 'text/csv' },
            new TextEncoder().encode('a,b\n'),
          ),
        );
        expect(key).toBe(`${area}/businesses/${BUSINESS_A}/${objectId}/file.csv`);
        // In the temp bucket, not in files-private.
        await expect(
          client.send(new HeadObjectCommand({ Bucket: config.tempBucket, Key: key })),
        ).resolves.toBeDefined();
        await expect(
          client.send(new HeadObjectCommand({ Bucket: config.privateBucket, Key: key })),
        ).rejects.toThrow();
        // A signed download works for the owner, and deleteObject removes the row's files.
        const link = await as(BUSINESS_A, () =>
          storage.createDownload(key, { fileName: 'Leads.csv' }),
        );
        expect(new URL(link.url).pathname).toBe(`/${config.tempBucket}/${key}`);
        expect((await fetch(link.url)).status).toBe(200);
        await as(BUSINESS_A, () => storage.deleteObject(area, objectId));
        expect(await as(BUSINESS_A, () => storage.head(key))).toBeNull();
      }
    } finally {
      client.destroy();
    }
  });

  it("refuses a signed link, read or delete of another business's temporary file (404)", async () => {
    const objectId = randomUUID();
    const key = await as(BUSINESS_A, () =>
      storage.write(
        { area: 'exports', objectId, name: 'contacts.csv', contentType: 'text/csv' },
        new TextEncoder().encode('a,b\n'),
      ),
    );
    await expect(
      as(BUSINESS_B, () => storage.createDownload(key, { fileName: 'x.csv' })),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(as(BUSINESS_B, () => storage.read(key))).rejects.toBeInstanceOf(NotFoundError);
    await expect(as(BUSINESS_B, () => storage.delete(key))).rejects.toBeInstanceOf(NotFoundError);
    // deleteObject from B builds B's prefix: A's file stays.
    await as(BUSINESS_B, () => storage.deleteObject('exports', objectId));
    expect(await as(BUSINESS_A, () => storage.head(key))).not.toBeNull();
    await as(BUSINESS_A, () => storage.delete(key));
  });

  it('has the lifecycle rules after set-up: exports 1 day, imports and import-reports 7 days', async () => {
    const client = rawClient();
    try {
      const result = await client.send(
        new GetBucketLifecycleConfigurationCommand({ Bucket: config.tempBucket }),
      );
      const rules = Object.fromEntries(
        (result.Rules ?? [])
          .filter((rule) => rule.Status === 'Enabled')
          .map((rule): [string, number | undefined] => [
            rule.Filter?.Prefix ?? '',
            rule.Expiration?.Days,
          ]),
      );
      expect(rules).toEqual({ 'exports/': 1, 'imports/': 7, 'import-reports/': 7 });
    } finally {
      client.destroy();
    }
  });
});

describe('deleting a whole business (D36)', () => {
  it('removes its files from every bucket and layout, also misplaced ones, and nobody else’s', async () => {
    const [gone, other] = [randomUUID(), randomUUID()];
    const client = rawClient();
    const buckets = [config.privateBucket, config.publicBucket, config.tempBucket];
    const keysOf = (businessId: string) => [
      `businesses/${businessId}/media/${randomUUID()}/original.jpg`,
      `businesses/${businessId}/no-longer-an-area/old.bin`,
      `exports/businesses/${businessId}/${randomUUID()}/contacts.csv`,
      `imports/businesses/${businessId}/${randomUUID()}/original.csv`,
      `import-reports/businesses/${businessId}/${randomUUID()}/errors.csv`,
    ];
    const listed = async (businessId: string) => {
      let count = 0;
      for (const Bucket of buckets) {
        for (const Prefix of businessPrefixes(businessId)) {
          count += (await client.send(new ListObjectsV2Command({ Bucket, Prefix }))).KeyCount ?? 0;
        }
      }
      return count;
    };
    try {
      for (const businessId of [gone, other]) {
        await Promise.all(
          buckets.flatMap((Bucket) =>
            keysOf(businessId).map((Key) =>
              client.send(new PutObjectCommand({ Bucket, Key, Body: 'x' })),
            ),
          ),
        );
      }
      expect(await as(gone, () => storage.deleteBusinessFiles())).toBe(15);
      expect(await listed(gone)).toBe(0);
      expect(await listed(other)).toBe(15);
      expect(await as(gone, () => storage.deleteBusinessFiles())).toBe(0);
      expect(await as(other, () => storage.deleteBusinessFiles())).toBe(15);
    } finally {
      client.destroy();
    }
  });
});

describe('without configuration', () => {
  it('answers SERVICE_UNAVAILABLE instead of failing to start', async () => {
    const none = createUnavailableStorage();
    await expect(
      as(BUSINESS_A, () =>
        none.createUpload({
          area: 'brochures',
          objectId: randomUUID(),
          name: 'original.pdf',
          contentType: 'application/pdf',
          sizeBytes: 1,
          allowed: BROCHURE_FILE_TYPES,
        }),
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });
});
