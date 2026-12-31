/** Which page of a snapshot a path shows, and the addresses the renderer builds from a snapshot. */
import type { HostMapEntry, PublishedPage, SiteSnapshot } from '@marketing-os/contracts';
import { isInFolders } from './host';

/**
 * The page at `path`, or null. A host in `folder` mode shows only `/blog` and `/offers` from the snapshot; every other
 * path belongs to the client's own site (passed on to it from Day 26, a 404 here until then).
 */
export function findPage(
  entry: HostMapEntry,
  snapshot: SiteSnapshot,
  path: string,
): PublishedPage | null {
  if (entry.serve === 'folder' && !isInFolders(path)) return null;
  return snapshot.pages.find((page) => page.path === path) ?? null;
}

/** The page's canonical address: the main domain (else the free address) and the page's path. */
export function canonicalUrl(entry: HostMapEntry, path: string): string {
  const origin = entry.canonicalOrigin.replace(/\/+$/, '');
  return path === '/' ? `${origin}/` : `${origin}${path}`;
}

/** Pages search engines may list: not hidden from search, and inside the folders in `folder` mode. */
export function listedPages(entry: HostMapEntry, snapshot: SiteSnapshot): PublishedPage[] {
  return snapshot.pages.filter(
    (page) => !page.seo.noIndex && (entry.serve === 'full_site' || isInFolders(page.path)),
  );
}

/** A click-to-chat address for the site's number: `https://wa.me/919876543210?text=…`. */
export function whatsappUrl(number: string, message: string): string {
  const digits = number.replace(/\D/g, '');
  const text = message.trim();
  return text === ''
    ? `https://wa.me/${digits}`
    : `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
