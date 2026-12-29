/**
 * `writePieces` when something breaks, against a small S3 look-alike on this computer: the real thing (MinIO)
 * cannot be told to fail. The normal case runs against MinIO in s3-storage.integration.test.ts.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  InternalError,
  NotFoundError,
  runWithContext,
  ServiceUnavailableError,
  type TenantDatabase,
} from '@marketing-os/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createS3Storage, createUnavailableStorage, WRITE_PIECE_BYTES } from './s3-storage.js';

const BUSINESS = '01950000-0000-7000-8000-000000000001';
const OBJECT = '01950000-0000-7000-8000-000000000002';
const target = {
  area: 'media',
  objectId: OBJECT,
  name: 'original.mp4',
  contentType: 'video/mp4',
} as const;

let server: Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

/** Notes every call in order; `refuse` gives the status a call fails with. */
async function lookAlike(refuse: (call: string) => number | undefined = () => undefined) {
  const calls: string[] = [];
  const parts: number[] = [];
  const listening = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const part = url.searchParams.get('partNumber');
    const call =
      req.method === 'PUT'
        ? `part ${String(part)}`
        : req.method === 'DELETE'
          ? 'abort'
          : url.searchParams.has('uploads')
            ? 'start'
            : 'complete';
    let size = 0;
    req.on('data', (chunk: Buffer) => (size += chunk.length));
    req.on('end', () => {
      calls.push(call);
      const status = refuse(call);
      if (status !== undefined) {
        res.writeHead(status).end();
        return;
      }
      if (call === 'start') {
        res.end(
          '<InitiateMultipartUploadResult><UploadId>upload-1</UploadId></InitiateMultipartUploadResult>',
        );
      } else if (call === 'complete') {
        res.end(
          '<CompleteMultipartUploadResult><ETag>"all"</ETag></CompleteMultipartUploadResult>',
        );
      } else if (call === 'abort') {
        res.writeHead(204).end();
      } else {
        parts.push(size);
        res.setHeader('ETag', `"${String(part)}"`);
        res.end();
      }
    });
  });
  server = listening;
  await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${String((listening.address() as AddressInfo).port)}`;
  const storage = createS3Storage({
    config: {
      endpoint,
      region: 'auto',
      accessKeyId: 'test',
      secretAccessKey: 'test',
      privateBucket: 'private',
      publicBucket: 'public',
      tempBucket: 'temp',
      publicBaseUrl: `${endpoint}/public`,
    },
  });
  const write = (pieces: AsyncIterable<Uint8Array>) =>
    runWithContext(
      {
        requestId: 'test',
        actorType: 'system',
        database: { forBusiness: () => ({}) } as unknown as TenantDatabase,
        businessId: BUSINESS,
      },
      () => storage.writePieces(target, pieces),
    );
  return { calls, parts, write };
}

// eslint-disable-next-line @typescript-eslint/require-await -- a source of pieces is async by contract
async function* pieces(...sizes: number[]): AsyncGenerator<Uint8Array> {
  for (const size of sizes) yield new Uint8Array(size);
}

describe('writePieces', () => {
  it('sends each piece before it asks for the next, and completes the file at the end', async () => {
    const { calls, parts, write } = await lookAlike();
    async function* noted() {
      for await (const piece of pieces(WRITE_PIECE_BYTES, WRITE_PIECE_BYTES, 7)) {
        calls.push('read');
        yield piece;
      }
    }
    expect(await write(noted())).toBe(`businesses/${BUSINESS}/media/${OBJECT}/original.mp4`);
    expect(calls).toEqual([
      'start',
      'read',
      'part 1',
      'read',
      'part 2',
      'read',
      'part 3',
      'complete',
    ]);
    expect(parts).toEqual([WRITE_PIECE_BYTES, WRITE_PIECE_BYTES, 7]);
  });

  it('sends only the piece again that storage did not take', async () => {
    let refused = false;
    const { calls, write } = await lookAlike((call) => {
      if (call !== 'part 2' || refused) return undefined;
      refused = true;
      return 503;
    });
    await write(pieces(WRITE_PIECE_BYTES, 7));
    expect(calls).toEqual(['start', 'part 1', 'part 2', 'part 2', 'complete']);
  });

  it('an outage is SERVICE_UNAVAILABLE, and the unfinished file is dropped', async () => {
    const { calls, write } = await lookAlike((call) => (call === 'part 2' ? 503 : undefined));
    await expect(write(pieces(WRITE_PIECE_BYTES, 7))).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
    expect(calls).not.toContain('complete');
    expect(calls.at(-1)).toBe('abort');
  });

  it("the source's own error is the one reported, also when dropping the file fails", async () => {
    const { calls, write } = await lookAlike((call) => (call === 'abort' ? 403 : undefined));
    async function* breaks(): AsyncGenerator<Uint8Array> {
      yield* pieces(WRITE_PIECE_BYTES);
      throw new NotFoundError();
    }
    await expect(write(breaks())).rejects.toBeInstanceOf(NotFoundError);
    expect(calls).toEqual(['start', 'part 1', 'abort']);
  });

  it.each([
    ['no pieces', []],
    ['an empty piece', [0]],
    ['a piece that is too large', [WRITE_PIECE_BYTES + 1]],
    ['a small piece that is not the last', [7, 7]],
  ])('refuses %s', async (_name, sizes) => {
    const { calls, write } = await lookAlike();
    await expect(write(pieces(...sizes))).rejects.toBeInstanceOf(InternalError);
    expect(calls).not.toContain('complete');
    expect(calls.at(-1)).toBe('abort');
  });

  it('is SERVICE_UNAVAILABLE without storage', async () => {
    await expect(createUnavailableStorage().writePieces(target, pieces(1))).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
  });
});
