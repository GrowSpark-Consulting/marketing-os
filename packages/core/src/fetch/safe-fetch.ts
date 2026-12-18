/**
 * The safe fetcher (Week 2 plan day 9): fetching a URL a user typed is a known attack path (SSRF),
 * so every request here keeps these rules:
 *
 * - Only `http:` and `https:` on the default ports (80, 443); no credentials in the URL.
 * - The host name is resolved first and EVERY address it resolves to must be public
 *   (address-policy.ts); otherwise the request is refused before any connection. The check runs in
 *   the connection's own DNS lookup, so the address that is checked is the address that is used
 *   (no DNS-rebinding window). IP-literal hosts are checked directly.
 * - Redirects are followed by hand, at most 3, and each new address goes through the same checks.
 * - 10 seconds for the whole page (headers and body); at most 2 MB of body, also after
 *   decompression. No cookies, no proxy, no authentication is ever sent.
 *
 * Failures are SafeFetchError with a reason the scan maps to its failure reasons; messages never
 * contain the response body.
 */
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { Agent, request, type Dispatcher } from 'undici';
import { isPublicAddress } from './address-policy.js';

export const SAFE_FETCH_LIMITS = Object.freeze({
  maxRedirects: 3,
  timeoutMs: 10_000,
  maxBytes: 2 * 1024 * 1024,
});

export const USER_AGENT =
  'Mozilla/5.0 (compatible; MarketingOSBot/1.0; reads the site its owner entered)';
/** The token robots.txt groups are matched against. */
export const ROBOTS_USER_AGENT = 'MarketingOSBot';

export type SafeFetchFailure =
  | 'invalid_url'
  | 'address_refused'
  | 'unreachable'
  | 'timeout'
  | 'too_large'
  | 'too_many_redirects'
  | 'http_error';

export class SafeFetchError extends Error {
  override readonly name = 'SafeFetchError';
  readonly reason: SafeFetchFailure;
  readonly status: number | undefined;
  constructor(reason: SafeFetchFailure, status?: number) {
    super(`Fetch refused or failed: ${reason}`);
    this.reason = reason;
    this.status = status;
  }
}

/** Resolves a host name to all its addresses (tests inject a fake resolver). */
export type Resolver = (hostname: string) => Promise<LookupAddress[]>;

export const systemResolver: Resolver = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true, order: 'verbatim' }, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses);
    });
  });

export interface SafeFetchOptions {
  resolver?: Resolver;
  /** Default isPublicAddress. Tests only: allow the local fixture server. */
  isAllowedAddress?: (address: string) => boolean;
  /** Default [80, 443] (plus the URL's default port). Tests only: the fixture server's port. */
  allowedPorts?: readonly number[];
  limits?: Partial<typeof SAFE_FETCH_LIMITS>;
}

export interface FetchedPage {
  /** The URL after redirects. */
  url: URL;
  status: number;
  contentType: string;
  body: Buffer;
}

export interface SafeFetcher {
  fetch(url: string | URL, options?: { accept?: string }): Promise<FetchedPage>;
  close(): Promise<void>;
}

class AddressRefused extends Error {
  override readonly name = 'AddressRefused';
  readonly code = 'EADDRREFUSED';
}

function parseUrl(input: string | URL, allowedPorts: readonly number[]): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new SafeFetchError('invalid_url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new SafeFetchError('invalid_url');
  if (url.username !== '' || url.password !== '') throw new SafeFetchError('invalid_url');
  const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
  if (!allowedPorts.includes(port)) throw new SafeFetchError('address_refused');
  url.hash = '';
  return url;
}

/** The host without IPv6 brackets. */
function bareHost(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}

/**
 * Decompresses a body (already capped at maxBytes compressed) without letting it grow past maxBytes:
 * zlib stops at `maxOutputLength` (a gzip bomb fails as too_large). Unknown encodings are refused.
 */
function decompress(body: Buffer, encoding: string | undefined, maxBytes: number): Buffer {
  const options = { maxOutputLength: maxBytes };
  try {
    switch ((encoding ?? '').trim().toLowerCase()) {
      case '':
      case 'identity':
        return body;
      case 'gzip':
      case 'x-gzip':
        return gunzipSync(body, options);
      case 'deflate':
        return inflateSync(body, options);
      case 'br':
        return brotliDecompressSync(body, options);
      default:
        throw new SafeFetchError('http_error');
    }
  } catch (error) {
    if (error instanceof SafeFetchError) throw error;
    if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new SafeFetchError('too_large');
    }
    throw new SafeFetchError('http_error');
  }
}

function header(headers: Dispatcher.ResponseData['headers'], name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export function createSafeFetcher(options: SafeFetchOptions = {}): SafeFetcher {
  const resolver = options.resolver ?? systemResolver;
  const allowed = options.isAllowedAddress ?? isPublicAddress;
  const allowedPorts = options.allowedPorts ?? [80, 443];
  const limits = { ...SAFE_FETCH_LIMITS, ...options.limits };

  /**
   * The connection's DNS lookup: resolves, refuses the host when ANY of its addresses is not
   * allowed, and hands the checked addresses to the socket.
   */
  const checkedLookup: LookupFunction = (
    hostname: string,
    lookupOptions: LookupOptions,
    callback: (
      error: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number,
    ) => void,
  ): void => {
    resolver(hostname).then(
      (addresses) => {
        if (addresses.length === 0 || addresses.some((a) => !allowed(a.address))) {
          callback(new AddressRefused('address refused'), '');
          return;
        }
        if (lookupOptions.all === true) {
          callback(null, addresses);
          return;
        }
        const first = addresses[0];
        if (first === undefined) {
          callback(new AddressRefused('address refused'), '');
          return;
        }
        callback(null, first.address, first.family);
      },
      (error: unknown) => {
        callback(error instanceof Error ? error : new Error('lookup failed'), '');
      },
    );
  };

  const agent = new Agent({
    connect: { lookup: checkedLookup, timeout: limits.timeoutMs },
    connectTimeout: limits.timeoutMs,
    headersTimeout: limits.timeoutMs,
    bodyTimeout: limits.timeoutMs,
    // undici's request() never follows redirects itself (no redirect interceptor here).
    keepAliveTimeout: 1_000,
  });

  /** Checks a URL before connecting: literal IPs directly; names in the lookup above. */
  async function precheck(url: URL): Promise<void> {
    const host = bareHost(url);
    if (isIP(host) !== 0) {
      if (!allowed(host)) throw new SafeFetchError('address_refused');
      return;
    }
    if (host === 'localhost' || host.endsWith('.localhost') || !host.includes('.')) {
      throw new SafeFetchError('address_refused');
    }
    let addresses: LookupAddress[];
    try {
      addresses = await resolver(host);
    } catch {
      throw new SafeFetchError('unreachable');
    }
    if (addresses.length === 0 || addresses.some((a) => !allowed(a.address))) {
      throw new SafeFetchError('address_refused');
    }
  }

  async function readCapped(
    body: Dispatcher.ResponseData['body'],
    encoding: string | undefined,
    signal: AbortSignal,
  ): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of body) {
        if (signal.aborted) throw new SafeFetchError('timeout');
        const buffer = chunk as Buffer;
        total += buffer.length;
        if (total > limits.maxBytes) throw new SafeFetchError('too_large');
        chunks.push(buffer);
      }
    } finally {
      body.destroy();
    }
    return decompress(Buffer.concat(chunks), encoding, limits.maxBytes);
  }

  async function fetchOnce(
    url: URL,
    accept: string,
    signal: AbortSignal,
  ): Promise<Dispatcher.ResponseData> {
    await precheck(url);
    try {
      return await request(url, {
        method: 'GET',
        dispatcher: agent,
        signal,
        headers: {
          'user-agent': USER_AGENT,
          accept,
          'accept-encoding': 'gzip, deflate, br',
          'accept-language': 'en-IN,en;q=0.9',
        },
      });
    } catch (error) {
      if (signal.aborted) throw new SafeFetchError('timeout');
      if (error instanceof AddressRefused || hasCause(error, AddressRefused)) {
        throw new SafeFetchError('address_refused');
      }
      const code = (error as { code?: string }).code ?? '';
      if (/TIMEOUT/i.test(code)) throw new SafeFetchError('timeout');
      throw new SafeFetchError('unreachable');
    }
  }

  return {
    async fetch(input, fetchOptions = {}) {
      const accept = fetchOptions.accept ?? 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1';
      const signal = AbortSignal.timeout(limits.timeoutMs);
      let url = parseUrl(input, allowedPorts);
      for (let redirects = 0; ; redirects += 1) {
        const response = await fetchOnce(url, accept, signal);
        const location = header(response.headers, 'location');
        if (response.statusCode >= 300 && response.statusCode < 400 && location !== undefined) {
          response.body.destroy();
          if (redirects >= limits.maxRedirects) throw new SafeFetchError('too_many_redirects');
          let next: URL;
          try {
            next = new URL(location, url);
          } catch {
            throw new SafeFetchError('invalid_url');
          }
          url = parseUrl(next, allowedPorts);
          continue;
        }
        const length = Number(header(response.headers, 'content-length') ?? '0');
        if (Number.isFinite(length) && length > limits.maxBytes) {
          response.body.destroy();
          throw new SafeFetchError('too_large');
        }
        if (response.statusCode >= 400) {
          response.body.destroy();
          throw new SafeFetchError('http_error', response.statusCode);
        }
        let body: Buffer;
        try {
          body = await readCapped(
            response.body,
            header(response.headers, 'content-encoding'),
            signal,
          );
        } catch (error) {
          if (error instanceof SafeFetchError) throw error;
          throw new SafeFetchError(signal.aborted ? 'timeout' : 'unreachable');
        }
        return {
          url,
          status: response.statusCode,
          contentType: (header(response.headers, 'content-type') ?? '').toLowerCase(),
          body,
        };
      }
    },
    close: () => agent.close(),
  };
}

function hasCause(error: unknown, type: new (...args: never[]) => Error): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (current instanceof type) return true;
    if (!(current instanceof Error)) return false;
    current = current.cause;
  }
  return false;
}
