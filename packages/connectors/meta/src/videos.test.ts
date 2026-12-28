/**
 * Day 22: videos in an ad account (D32), on recorded answers; the file itself goes to a server on this
 * computer, never to Meta.
 */
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createMemoryMetaLimiter,
  createMetaClient,
  explainVideoError,
  finishVideoUpload,
  isMetaUploadUrl,
  readVideoStatus,
  readVideoThumbnails,
  sendVideoFile,
  startVideoUpload,
  streamUpload,
  videoUploadMayWork,
  type UploadTransport,
} from './index.js';
import {
  blockRealFetch,
  fixture,
  fixtureFetch,
  TEST_CONFIG,
  TEST_TOKEN,
  type Recorded,
} from './test-support.js';

beforeAll(() => {
  blockRealFetch();
});

const ACCOUNT = '1001001001';
const VIDEO = '5001001001';
const EDGE = `POST act_${ACCOUNT}/video_ads`;
const UPLOAD_URL = `https://rupload.facebook.com/video-ads-upload/v27.0/${VIDEO}`;
const MB = 1024 * 1024;

function clientWith(routes: Record<string, Recorded | Recorded[]>, upload?: UploadTransport) {
  const recorded = fixtureFetch(routes);
  const locks: { key: string; exclusive: boolean }[] = [];
  const limiter = createMemoryMetaLimiter();
  const client = createMetaClient({
    config: TEST_CONFIG,
    fetch: recorded.fetch,
    upload: upload ?? (() => Promise.reject(new Error('no upload expected'))),
    sleep: () => Promise.resolve(),
    maxWaitMs: 0,
    businessKey: () => 'biz',
    limiter: {
      ...limiter,
      tryAcquire: (key, options) => {
        locks.push({ key, exclusive: options.exclusive });
        return limiter.tryAcquire(key, options);
      },
    },
  });
  return { client, recorded, locks };
}

// ---- A server that stands in for Meta's upload address -----------------------------------------------------

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});
async function serve(listener: RequestListener): Promise<UploadTransport> {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return (_url, request) => streamUpload(`http://127.0.0.1:${String(port)}/upload`, request);
}
const file = (offset: number, sizeBytes: number, body: AsyncIterable<Uint8Array>) => ({
  uploadUrl: UPLOAD_URL,
  offset,
  sizeBytes,
  body,
});
// eslint-disable-next-line @typescript-eslint/require-await -- the pieces of a file come one by one
async function* pieces(count: number, bytes: number): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < count; i += 1) yield Buffer.alloc(bytes, i);
}

describe('sending the file', () => {
  it('sends the rest from the offset, exactly as long as it says, the token in a header only', async () => {
    let seen: { headers: Record<string, unknown>; url: string | undefined; body: Buffer } | null =
      null;
    const upload = await serve((req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (part: Buffer) => parts.push(part));
      req.on('end', () => {
        seen = { headers: req.headers, url: req.url, body: Buffer.concat(parts) };
        res.end(JSON.stringify({ success: true }));
      });
    });
    const { client, locks } = clientWith({}, upload);
    await sendVideoFile(client, TEST_TOKEN, ACCOUNT, file(5, 11, pieces(2, 3)));
    expect(seen).toMatchObject({
      url: '/upload',
      headers: {
        authorization: `OAuth ${TEST_TOKEN}`,
        offset: '5',
        file_size: '11',
        'content-length': '6',
      },
      body: Buffer.from([0, 0, 0, 1, 1, 1]),
    });
    // Minutes of upload never close the ad account's line: a campaign can be paused meanwhile.
    expect(locks.length).toBeGreaterThan(0);
    expect(locks.every(({ exclusive }) => !exclusive)).toBe(true);
  });

  it('a 200 MB video stays under the memory ceiling, however slowly it is taken', async () => {
    // The worker has 512 MB for everything; the file alone would take 200.
    const CEILING = 128 * MB;
    const SIZE = 200 * MB;
    const PIECE = 4 * MB;
    let received = 0;
    const upload = await serve((req, res) => {
      req.on('data', (part: Buffer) => {
        received += part.length;
        // Slower than the disk: what is read ahead would pile up here.
        if (received % (8 * MB) < part.length) {
          req.pause();
          setTimeout(() => req.resume(), 5);
        }
      });
      req.on('end', () => res.end(JSON.stringify({ success: true })));
    });
    let mostOnTheWay = 0;
    let mostMemory = 0;
    const before = process.memoryUsage().rss;
    // eslint-disable-next-line @typescript-eslint/require-await -- as above
    async function* film() {
      for (let sent = 0; sent < SIZE; sent += PIECE) {
        // Handed over but not received yet: the same whenever the garbage collector runs.
        mostOnTheWay = Math.max(mostOnTheWay, sent - received);
        mostMemory = Math.max(mostMemory, process.memoryUsage().rss - before);
        yield Buffer.alloc(PIECE, 1);
      }
    }
    const { client } = clientWith({}, upload);
    await sendVideoFile(client, TEST_TOKEN, ACCOUNT, file(0, SIZE, film()));
    expect(received).toBe(SIZE);
    expect(mostOnTheWay).toBeLessThanOrEqual(5 * PIECE);
    expect(mostMemory).toBeLessThan(CEILING);
  }, 60_000);

  it('a refusal while it is still sending ends the reading, with Meta’s reason', async () => {
    const upload = await serve((_req, res) => {
      res.statusCode = 400;
      res.end(JSON.stringify(fixture('error-token-expired').body));
    });
    let read = 0;
    let closed = false;
    async function* endless() {
      try {
        for (;;) {
          read += 1;
          await new Promise((resolve) => setTimeout(resolve, 1));
          yield Buffer.alloc(64 * 1024);
        }
      } finally {
        closed = true;
      }
    }
    const { client } = clientWith({}, upload);
    await expect(
      sendVideoFile(client, TEST_TOKEN, ACCOUNT, file(0, 1000 * MB, endless())),
    ).rejects.toMatchObject({ kind: 'token_expired' });
    await vi.waitFor(() => {
      expect(closed).toBe(true);
    });
    expect(read).toBeLessThan(2000);
  });

  it('a cut line, a file that cannot be read and an unclear answer can be tried again', async () => {
    const outcome = async (listener: RequestListener, body: AsyncIterable<Uint8Array>) => {
      const { client } = clientWith({}, await serve(listener));
      return sendVideoFile(client, TEST_TOKEN, ACCOUNT, file(0, 30, body));
    };
    const swallow: RequestListener = (req, res) => {
      req.resume();
      req.on('end', () => res.end('not json'));
    };
    await expect(outcome(swallow, pieces(3, 10))).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(outcome((req) => req.socket.destroy(), pieces(3, 10))).rejects.toMatchObject({
      kind: 'unavailable',
    });
    // eslint-disable-next-line @typescript-eslint/require-await -- as above
    async function* breaks(): AsyncGenerator<Uint8Array> {
      yield Buffer.alloc(10);
      throw new Error('storage is down');
    }
    await expect(outcome(swallow, breaks())).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('gives up when nothing moves', async () => {
    const upload = await serve(() => undefined);
    await expect(
      upload('x', { headers: {}, body: pieces(1, 1), contentLength: 1, idleTimeoutMs: 50 }),
    ).rejects.toThrow('timed out');
  });

  it('the token goes to Meta’s upload address only', async () => {
    for (const url of [
      'http://rupload.facebook.com/x',
      'https://rupload.facebook.com.evil.example/x',
      'https://evil.example/rupload.facebook.com',
      'https://a@rupload.facebook.com/x',
      'https://rupload.facebook.com:8443/x',
      'nonsense',
    ]) {
      expect(isMetaUploadUrl(url)).toBe(false);
      const { client } = clientWith({});
      await expect(
        sendVideoFile(client, TEST_TOKEN, ACCOUNT, { ...file(0, 1, pieces(1, 1)), uploadUrl: url }),
      ).rejects.toMatchObject({ kind: 'unavailable' });
      const started = { status: 200, body: { video_id: VIDEO, upload_url: url } };
      const { client: starting } = clientWith({ [EDGE]: started });
      await expect(startVideoUpload(starting, TEST_TOKEN, ACCOUNT)).rejects.toMatchObject({
        kind: 'unavailable',
      });
    }
  });
});

describe('the steps around it', () => {
  it('starts and finishes an upload', async () => {
    const { client, recorded } = clientWith({
      [EDGE]: [fixture('video-upload-started'), fixture('video-upload-finished')],
    });
    expect(await startVideoUpload(client, TEST_TOKEN, ACCOUNT)).toEqual({
      videoId: VIDEO,
      uploadUrl: UPLOAD_URL,
    });
    await finishVideoUpload(client, TEST_TOKEN, ACCOUNT, VIDEO);
    expect(recorded.requests.map(({ form }) => Object.fromEntries(form ?? []))).toEqual([
      expect.objectContaining({ upload_phase: 'start' }),
      expect.objectContaining({ upload_phase: 'finish', video_id: VIDEO }),
    ]);
  });

  it.each([
    ['video-uploading', { state: 'uploading', bytesTransferred: 100, errorCode: null }],
    ['video-processing', { state: 'processing', errorCode: null }],
    ['video-ready', { state: 'ready', errorCode: null }],
    ['video-failed', { state: 'failed', errorCode: 1363024 }],
    ['video-expired', { state: 'expired' }],
  ])('%s', async (name, expected) => {
    const { client, recorded } = clientWith({ [VIDEO]: fixture(name) });
    expect(await readVideoStatus(client, TEST_TOKEN, ACCOUNT, VIDEO)).toMatchObject(expected);
    expect(recorded.urls[0]?.searchParams.get('fields')).toBe('status');
  });

  it('an answer without a status is tried again later', async () => {
    const { client } = clientWith({ [VIDEO]: { status: 200, body: { id: VIDEO } } });
    await expect(readVideoStatus(client, TEST_TOKEN, ACCOUNT, VIDEO)).rejects.toMatchObject({
      kind: 'unavailable',
    });
  });

  it('lists the thumbnails, Meta’s favourite first, and only from its own file servers', async () => {
    const recorded = fixture('video-thumbnails');
    const { data } = recorded.body as { data: object[] };
    const strange = { id: '9', uri: 'https://files.example.com/x.jpg', width: 1, height: 1 };
    const { client } = clientWith({
      [`${VIDEO}/thumbnails`]: { status: 200, body: { data: [strange, ...data] } },
    });
    const list = await readVideoThumbnails(client, TEST_TOKEN, ACCOUNT, VIDEO);
    expect(list.map(({ id, preferred }) => [id, preferred])).toEqual([
      ['6001001002', true],
      ['6001001001', false],
    ]);
  });

  it('says why in our words, and knows what a new upload may cure', () => {
    expect(explainVideoError(1363024)).toContain('MP4');
    expect(explainVideoError(1363026)).toContain('40 minutes');
    expect(explainVideoError(null)).toBe(explainVideoError(99));
    expect([1363019, 1363024, null].map(videoUploadMayWork)).toEqual([true, false, false]);
  });
});
