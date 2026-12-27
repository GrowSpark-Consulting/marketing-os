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
