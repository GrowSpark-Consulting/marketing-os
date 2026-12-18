/**
 * The safe website reader's security rules (Week 2 plan day 9, risk "website reading is an attack
 * path"): private, loopback, link-local and cloud-metadata addresses are refused, also after a
 * redirect and when DNS changes its answer between the check and the connection; size, time and
 * redirect limits hold. A local HTTP server plays the website; a fake resolver plays DNS.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPublicAddress } from './address-policy.js';
import { createSafeFetcher, SafeFetchError, type Resolver } from './safe-fetch.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const routes = new Map<string, Handler>();
let server: Server;
let port: number;

beforeAll(async () => {
  server = createServer((req, res) => {
    const handler = routes.get(req.url ?? '/');
    if (handler === undefined) {
      res.writeHead(404).end('not found');
      return;
    }
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

/** DNS for the tests: names → addresses. */
function fakeDns(table: Record<string, string[]>): Resolver {
  return (hostname) => {
    const addresses = table[hostname];
    if (addresses === undefined) return Promise.reject(new Error('ENOTFOUND'));
    return Promise.resolve(
      addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    );
  };
}

/** The fixture server (127.0.0.1) counts as a public website; every other rule is the real one. */
function fixtureFetcher(dns: Record<string, string[]> = {}, limits = {}) {
  return createSafeFetcher({
    resolver: fakeDns({ 'site.test': ['127.0.0.1'], ...dns }),
    isAllowedAddress: (address) => address === '127.0.0.1' || isPublicAddress(address),
    allowedPorts: [80, 443, port],
    limits,
  });
}

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SafeFetchError) return error.reason;
    throw error;
  }
  return 'ok';
}

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '0.0.0.0',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '169.254.170.2',
    '100.100.100.200',
    '100.64.0.1',
    '192.0.0.192',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a9fe:a9fe',
    '2002:7f00:1::',
    '2001::1',
    'fe80::1',
    'fd00:ec2::254',
    'fc00::1',
    'ff02::1',
    'fe80::1%eth0',
    'localhost',
    '',
  ])('refuses %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '2a00:1450:4001::200e'])(
    'allows public %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );
});

describe('the safe fetcher refuses before connecting', () => {
  const fetcher = createSafeFetcher({
    resolver: fakeDns({
      'metadata.google.internal': ['169.254.169.254'],
      'intranet.example.com': ['10.0.0.5'],
      'mixed.example.com': ['93.184.216.34', '10.0.0.5'],
      'v6-loopback.example.com': ['::1'],
      'example.com': ['93.184.216.34'],
    }),
  });
  afterAll(() => fetcher.close());

  it.each([
    ['http://localhost/', 'address_refused'],
    ['http://app.localhost/', 'address_refused'],
    ['http://127.0.0.1/', 'address_refused'],
    ['http://127.1/', 'address_refused'],
    ['http://2130706433/', 'address_refused'],
    ['http://0x7f.0.0.1/', 'address_refused'],
    ['http://[::1]/', 'address_refused'],
    ['http://[::ffff:127.0.0.1]/', 'address_refused'],
    ['http://10.0.0.1/', 'address_refused'],
    ['http://192.168.0.1/', 'address_refused'],
    ['http://172.20.0.1/', 'address_refused'],
    ['http://169.254.169.254/latest/meta-data/', 'address_refused'],
    ['http://[fd00:ec2::254]/', 'address_refused'],
    ['http://100.100.100.200/latest/meta-data/', 'address_refused'],
    ['http://metadata.google.internal/computeMetadata/v1/', 'address_refused'],
    ['http://intranet.example.com/', 'address_refused'],
    ['http://mixed.example.com/', 'address_refused'],
    ['http://v6-loopback.example.com/', 'address_refused'],
    ['http://example.com:8080/', 'address_refused'],
    ['http://example.com:22/', 'address_refused'],
    ['ftp://example.com/', 'invalid_url'],
    ['file:///etc/passwd', 'invalid_url'],
    ['gopher://example.com/', 'invalid_url'],
    ['http://user:secret@example.com/', 'invalid_url'],
    ['not a url', 'invalid_url'],
    ['http://does-not-exist.example.com/', 'unreachable'],
  ])('%s → %s', async (url, expected) => {
    expect(await reason(fetcher.fetch(url))).toBe(expected);
  });
});

describe('the safe fetcher with a website', () => {
  it('reads a page', async () => {
    routes.set('/hello', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<p>Hello</p>');
    });
    const fetcher = fixtureFetcher();
    const page = await fetcher.fetch(`http://site.test:${String(port)}/hello`);
    expect(page.status).toBe(200);
    expect(page.contentType).toContain('text/html');
    expect(page.body.toString()).toBe('<p>Hello</p>');
    await fetcher.close();
  });

  it('refuses a redirect into the cloud metadata address or a private network', async () => {
    routes.set('/to-metadata', (_req, res) => {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }).end();
    });
    routes.set('/to-intranet', (_req, res) => {
      res.writeHead(301, { location: `http://intranet.test:${String(port)}/admin` }).end();
    });
    routes.set('/to-localhost', (_req, res) => {
      res.writeHead(307, { location: 'http://localhost/' }).end();
    });
    routes.set('/to-file', (_req, res) => {
      res.writeHead(302, { location: 'file:///etc/passwd' }).end();
    });
    const fetcher = fixtureFetcher({ 'intranet.test': ['10.0.0.5'] });
    const base = `http://site.test:${String(port)}`;
    expect(await reason(fetcher.fetch(`${base}/to-metadata`))).toBe('address_refused');
    expect(await reason(fetcher.fetch(`${base}/to-intranet`))).toBe('address_refused');
    expect(await reason(fetcher.fetch(`${base}/to-localhost`))).toBe('address_refused');
    expect(await reason(fetcher.fetch(`${base}/to-file`))).toBe('invalid_url');
    await fetcher.close();
  });

  it('follows at most 3 redirects', async () => {
    for (let i = 0; i < 5; i += 1) {
      routes.set(`/hop${String(i)}`, (_req, res) => {
        res.writeHead(302, { location: `/hop${String(i + 1)}` }).end();
      });
    }
    routes.set('/hop5', (_req, res) => res.writeHead(200).end('end'));
    routes.set('/three', (_req, res) => res.writeHead(302, { location: '/hop3' }).end());
    const fetcher = fixtureFetcher();
    const base = `http://site.test:${String(port)}`;
    expect(await reason(fetcher.fetch(`${base}/hop0`))).toBe('too_many_redirects');
    // /three → /hop3 → /hop4 → /hop5: three redirects, allowed.
    expect((await fetcher.fetch(`${base}/three`)).body.toString()).toBe('end');
    await fetcher.close();
  });

  it('checks the address the connection really uses (DNS rebinding)', async () => {
    routes.set('/rebind', (_req, res) => res.writeHead(200).end('secret'));
    let calls = 0;
    // First answer (the pre-check) is the "public" fixture; the connection's lookup gets 10.0.0.5.
    const fetcher = createSafeFetcher({
      resolver: () => {
        calls += 1;
        const address = calls === 1 ? '127.0.0.1' : '10.0.0.5';
        return Promise.resolve([{ address, family: 4 }]);
      },
      isAllowedAddress: (address) => address === '127.0.0.1' || isPublicAddress(address),
      allowedPorts: [port],
    });
    expect(await reason(fetcher.fetch(`http://rebind.test:${String(port)}/rebind`))).toBe(
      'address_refused',
    );
    expect(calls).toBeGreaterThanOrEqual(2);
    await fetcher.close();
  });

  it('stops at 2 MB, also for a compressed body that expands (gzip bomb)', async () => {
    const big = Buffer.alloc(2 * 1024 * 1024 + 10, 97);
    routes.set('/declared', (_req, res) => {
      res.writeHead(200, { 'content-length': String(big.length) }).end(big);
    });
    routes.set('/streamed', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.write(big.subarray(0, 1024 * 1024));
      res.end(big.subarray(1024 * 1024));
    });
    const bomb = gzipSync(Buffer.alloc(20 * 1024 * 1024, 0));
    routes.set('/bomb', (_req, res) => {
      res.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'text/html' }).end(bomb);
    });
    const fetcher = fixtureFetcher();
    const base = `http://site.test:${String(port)}`;
    expect(bomb.length).toBeLessThan(100 * 1024);
    expect(await reason(fetcher.fetch(`${base}/declared`))).toBe('too_large');
    expect(await reason(fetcher.fetch(`${base}/streamed`))).toBe('too_large');
    expect(await reason(fetcher.fetch(`${base}/bomb`))).toBe('too_large');
    await fetcher.close();
  });

  it('gives up after the time limit', async () => {
    routes.set('/slow', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.write('<p>start');
      // Never ends.
    });
    const fetcher = fixtureFetcher({}, { timeoutMs: 300 });
    expect(await reason(fetcher.fetch(`http://site.test:${String(port)}/slow`))).toBe('timeout');
    await fetcher.close();
  });

  it('reports an HTTP error status', async () => {
    const fetcher = fixtureFetcher();
    const error = await fetcher
      .fetch(`http://site.test:${String(port)}/missing`)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SafeFetchError);
    expect(error).toMatchObject({ reason: 'http_error', status: 404 });
    await fetcher.close();
  });
});
