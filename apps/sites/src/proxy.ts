/**
 * Runs before every page (Next.js 16 `proxy`, Node.js runtime; Week 4 plan day 26):
 *
 * - The check page (`DOMAIN_CHECK_PATH`, contracts domains.ts): answers with the host it was asked for, on every host, so
 *   our domain check can see that DNS or a client's rewrite rule sends the domain to us, over HTTPS.
 * - Mode 2 (`folder` with an `originHost`): every path outside `/blog` and `/offers` is passed to the client's own server,
 *   which our checks found to be a public address (D2, D3). Without an origin those paths are a 404 here.
 *
 * Everything else goes on to the pages, with a script policy and its nonce (`lib/csp.ts`, day 28). A lookup that fails here
 * also goes on: the page shows "briefly unavailable".
 */
import { NextResponse, type NextRequest } from 'next/server';
import { DOMAIN_CHECK_PATH, domainCheckBody } from '@marketing-os/contracts';
import { createSitesPublishedReader, sitesReaderConfigFromEnv } from '@marketing-os/storage';
import { contentSecurityPolicy, newNonce } from './lib/csp';
import { isInFolders, normalizeHost } from './lib/host';
import { createSiteLoader, type SiteLoader } from './lib/site-loader';

let loader: SiteLoader | undefined;

function siteLoader(): SiteLoader {
  if (loader === undefined) {
    const config = sitesReaderConfigFromEnv();
    loader = createSiteLoader({
      source: config === undefined ? undefined : createSitesPublishedReader(config),
    });
  }
  return loader;
}

export function proxy(request: NextRequest): Promise<Response> {
  return handleRequest(request, siteLoader());
}

/** On to our page, with a new nonce: Next.js reads it from the request's policy and puts it on its scripts. */
function ourPage(request: NextRequest): NextResponse {
  const policy = contentSecurityPolicy(newNonce(), {
    development: process.env.NODE_ENV === 'development',
  });
  const headers = new Headers(request.headers);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

/** The proxy with a given loader (tests). */
export async function handleRequest(request: NextRequest, sites: SiteLoader): Promise<Response> {
  const host = normalizeHost(request.headers.get('host'));
  const path = request.nextUrl.pathname;
  if (path === DOMAIN_CHECK_PATH) {
    return new Response(host === null ? 'not found' : domainCheckBody(host), {
      status: host === null ? 404 : 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  if (host === null || isInFolders(path.toLowerCase())) return ourPage(request);
  const site = await sites.lookup(host);
  if (site.kind !== 'site' || site.entry.serve !== 'folder' || site.entry.originHost === null) {
    return ourPage(request);
  }
  const origin = normalizeHost(site.entry.originHost);
  if (origin === null || origin === host) return ourPage(request);
  return NextResponse.rewrite(new URL(`${path}${request.nextUrl.search}`, `https://${origin}`));
}

export const config = {
  // Not our own build files: those are always ours, on every host.
  matcher: ['/((?!_next/).*)'],
};
