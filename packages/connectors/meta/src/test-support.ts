/**
 * Recorded-response testing for the Meta connector (no live calls in CI, D23). A fixture is a JSON
 * file under src/fixtures/: `{ status, headers?, body }`. `fixtureFetch` answers each Graph path
 * with the fixture registered for it and records every URL it was asked for; any other URL fails
 * the test. `blockRealFetch` makes the global fetch throw, so a test that forgets a fixture fails
 * instead of calling Meta.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { MetaAppConfig } from './config.js';
import type { FetchLike } from './client.js';

export interface Recorded {
  status: number;
  headers?: Record<string, string>;
  body: unknown;
}

export const TEST_APP_SECRET = 'testappsecret0123456789abcdef0123';

export const TEST_CONFIG: MetaAppConfig = Object.freeze({
  appId: '111222333444555',
  appSecret: TEST_APP_SECRET,
  loginConfigId: '999888777666555',
  graphApiVersion: 'v27.0',
  redirectUri: 'http://localhost:3000/connections/meta/callback',
});

/** A fake system-user token: Meta-shaped (EAA…), so the scrubbers recognise it. */
export const TEST_TOKEN = 'EAAtestSystemUserToken0123456789abcdefABCDEF';

/** The Page token in fixtures/page-token.json (day 15): it must reach the vault only. */
export const TEST_PAGE_TOKEN = 'EAAtestPageTokenSunriseDental0123456789abcdefAB';

export function fixture(name: string): Recorded {
  const path = fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as Recorded;
}

export function respond(recorded: Recorded): Response {
  return new Response(JSON.stringify(recorded.body), {
    status: recorded.status,
    headers: { 'content-type': 'application/json', ...recorded.headers },
  });
}

export interface FixtureFetch {
  fetch: FetchLike;
  /** Every URL requested, in order. */
  urls: URL[];
  /** Day 16: every request with its method and form body (POST; day 18: multipart too), in order. */
  requests: { method: string; url: URL; form: URLSearchParams | null }[];
}

function formOf(body: RequestInit['body']): URLSearchParams | null {
  if (typeof body === 'string') return new URLSearchParams(body);
  if (!(body instanceof FormData)) return null;
  const form = new URLSearchParams();
  for (const [key, value] of body) if (typeof value === 'string') form.append(key, value);
  return form;
}

/**
 * Routes: Graph path (without the version, e.g. `me/permissions` or `act_123`) → one recorded
 * response, or a list served in order (the last one repeats). A route can match on a query
 * parameter with `path?key=value`. Day 16: a route for another method than GET starts with it,
 * e.g. `POST 123/subscribed_apps`; a route without a method matches GET only.
 */
export function fixtureFetch(routes: Record<string, Recorded | Recorded[]>): FixtureFetch {
  const urls: URL[] = [];
  const requests: FixtureFetch['requests'] = [];
  const served = new Map<string, number>();
  const fetch: FetchLike = (input, init) => {
    const url = new URL(input);
    urls.push(url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body;
    requests.push({ method, url, form: formOf(body) });
    const path = url.pathname.replace(/^\/v\d+\.\d+\//, '');
    const candidates = Object.keys(routes).filter((route) => {
      const spaced = /^(GET|POST|DELETE) (.+)$/.exec(route);
      if ((spaced?.[1] ?? 'GET') !== method) return false;
      const key = spaced?.[2] ?? route;
      const [p, q] = key.split('?');
      if (p !== path) return false;
      if (q === undefined) return true;
      const [k, v] = q.split('=');
      return k !== undefined && url.searchParams.get(k) === (v ?? '');
    });
    // Most specific (with a query condition) first.
    candidates.sort((a, b) => b.length - a.length);
    const key = candidates[0];
    if (key === undefined) return Promise.reject(new Error(`No fixture for ${method} ${path}`));
    const entry = routes[key];
    if (entry === undefined) return Promise.reject(new Error(`No fixture for ${method} ${path}`));
    const list = Array.isArray(entry) ? entry : [entry];
    const index = served.get(key) ?? 0;
    served.set(key, index + 1);
    const recorded = list[Math.min(index, list.length - 1)];
    if (recorded === undefined) return Promise.reject(new Error(`Empty fixture for ${path}`));
    return Promise.resolve(respond(recorded));
  };
  return { fetch, urls, requests };
}

/** Makes the global fetch throw for the rest of the test file. */
export function blockRealFetch(): void {
  globalThis.fetch = () =>
    Promise.reject(new Error('Real network calls are not allowed in tests.'));
}

export interface TestMp4 {
  durationMs?: number;
  /** As shown to the viewer. */
  width?: number;
  height?: number;
  /** Filmed on its side, as phones do. */
  turned?: boolean;
  /** Bytes of film; the index comes after it. */
  filmBytes?: number;
}
/** The boxes of an MP4 with no real film in it (day 22): enough to read its length and shape. */
export function testMp4(options: TestMp4 = {}): Uint8Array {
  const {
    durationMs = 15_000,
    width = 1080,
    height = 1920,
    turned = false,
    filmBytes = 64,
  } = options;
  const box = (type: string, ...content: Uint8Array[]) => {
    const body = Buffer.concat(content);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length + 8);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, body]);
  };
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(durationMs, 16);
  const tkhd = Buffer.alloc(84);
  // The matrix: [a b u; c d v; x y w]; a quarter turn has a = 0 and b = 1.
  tkhd.writeInt32BE(turned ? 0 : 0x10000, 40);
  tkhd.writeInt32BE(turned ? 0x10000 : 0, 44);
  tkhd.writeUInt32BE((turned ? height : width) * 65536, 76);
  tkhd.writeUInt32BE((turned ? width : height) * 65536, 80);
  const handler = (type: string) =>
    box('mdia', box('hdlr', Buffer.from(`\0\0\0\0\0\0\0\0${type}`, 'latin1')));
  return Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0mp42', 'latin1')),
    box('mdat', Buffer.alloc(filmBytes, 7)),
    box(
      'moov',
      box('mvhd', mvhd),
      box('trak', box('tkhd', Buffer.alloc(84)), handler('soun')),
      box('trak', box('tkhd', tkhd), handler('vide')),
    ),
  ]);
}
