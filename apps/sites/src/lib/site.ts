/**
 * The site of the current request, server side only. One loader per server process (its cache is shared by all
 * requests); `cache` makes the layout, the page and its metadata share one lookup per request.
 */
import { headers } from 'next/headers';
import { cache } from 'react';
import { createSitesPublishedReader, sitesReaderConfigFromEnv } from '@marketing-os/storage';
import { normalizeHost } from './host';
import { createSiteLoader, type SiteLoader, type SiteLookup } from './site-loader';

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

/** The request's host as the host map stores it, or null. */
export const requestHost = cache(async (): Promise<string | null> => {
  const list = await headers();
  return normalizeHost(list.get('host'));
});

export const currentSite = cache(async (): Promise<SiteLookup> => {
  const host = await requestHost();
  if (host === null) return { kind: 'not_found' };
  return siteLoader().lookup(host);
});
