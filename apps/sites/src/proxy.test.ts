import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';
import { domainCheckBody } from '@marketing-os/contracts';
import { handleRequest } from './proxy';
import type { SiteLoader } from './lib/site-loader';
import { entryFixture, snapshotFixture } from './test/fixture';

// The storage reader is not needed here (each test gives its own loader).
vi.mock('@marketing-os/storage', () => ({
  createSitesPublishedReader: () => undefined,
  sitesReaderConfigFromEnv: () => undefined,
}));

const request = (host: string, path: string) =>
  new NextRequest(`http://127.0.0.1:3100${path}`, { headers: { host } });

const loaderOf = (entry: ReturnType<typeof entryFixture> | null): SiteLoader => ({
  lookup: () =>
    Promise.resolve(
      entry === null ? { kind: 'not_found' } : { kind: 'site', entry, snapshot: snapshotFixture() },
    ),
});

describe('proxy', () => {
  it('answers the check page with the host it was asked for, on any host', async () => {
    const response = await handleRequest(
      request('Fwd--abc.Sites.example.com', '/offers/.well-known/marketing-os-check'),
      loaderOf(null),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(domainCheckBody('fwd--abc.sites.example.com'));
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('passes paths outside the folders to the client server in mode 2', async () => {
    const entry = entryFixture({ serve: 'folder', originHost: 'origin.abc.com' });
    const response = await handleRequest(request('abc.com', '/about?x=1'), loaderOf(entry));
    expect(response.headers.get('x-middleware-rewrite')).toBe('https://origin.abc.com/about?x=1');
  });

  it('serves the folders itself, and everything on a whole-site host', async () => {
    const folder = entryFixture({ serve: 'folder', originHost: 'origin.abc.com' });
    const offers = await handleRequest(request('abc.com', '/offers/diwali'), loaderOf(folder));
    expect(offers.headers.get('x-middleware-rewrite')).toBeNull();
    expect(offers.headers.get('x-middleware-next')).toBe('1');
    const full = await handleRequest(request('abc.com', '/about'), loaderOf(entryFixture()));
    expect(full.headers.get('x-middleware-rewrite')).toBeNull();
  });

  it('gives our pages a script policy with a new nonce, and the client server none', async () => {
    const first = await handleRequest(request('abc.com', '/about'), loaderOf(entryFixture()));
    const second = await handleRequest(request('abc.com', '/about'), loaderOf(entryFixture()));
    const policy = first.headers.get('content-security-policy') ?? '';
    expect(policy).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]{24}' 'strict-dynamic'/);
    expect(policy).toBe(first.headers.get('x-middleware-request-content-security-policy'));
    expect(second.headers.get('content-security-policy')).not.toBe(policy);
    const passed = await handleRequest(
      request('abc.com', '/about'),
      loaderOf(entryFixture({ serve: 'folder', originHost: 'origin.abc.com' })),
    );
    expect(passed.headers.get('content-security-policy')).toBeNull();
  });

  it('never passes a request on without an origin', async () => {
    const entry = entryFixture({ serve: 'folder', originHost: null });
    const response = await handleRequest(request('abc.com', '/about'), loaderOf(entry));
    expect(response.headers.get('x-middleware-rewrite')).toBeNull();
  });
});
