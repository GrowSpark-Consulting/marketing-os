/**
 * Host and path handling. The host map stores hosts lower case, without port and without a dot at the end
 * (contracts `hostMapEntrySchema`), so a request's host is put in that form before the lookup. Anything else is not a
 * host we serve.
 */

const HOST_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** `Shop.Example.com:443.` → `shop.example.com`; null when it is not a plain DNS name (an IP in brackets, spaces…). */
export function normalizeHost(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  let host = raw.trim().toLowerCase();
  if (host.startsWith('[')) return null;
  const colon = host.lastIndexOf(':');
  if (colon !== -1) {
    if (!/^\d{1,5}$/.test(host.slice(colon + 1))) return null;
    host = host.slice(0, colon);
  }
  if (host.endsWith('.')) host = host.slice(0, -1);
  return HOST_PATTERN.test(host) ? host : null;
}

/** The page path of a request: `/` or `/services/cleaning`, without a slash at the end. */
export function pathFromSegments(segments: readonly string[] | undefined): string {
  const parts = (segments ?? []).filter((part) => part !== '');
  return parts.length === 0 ? '/' : `/${parts.map((part) => part.toLowerCase()).join('/')}`;
}

/** The two folders a host in `folder` mode serves from the snapshot (contracts `HOST_SERVE_MODES`). */
export const FOLDER_MODE_PREFIXES = ['/blog', '/offers'] as const;

export function isInFolders(path: string): boolean {
  return FOLDER_MODE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}
