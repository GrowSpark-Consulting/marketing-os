/**
 * The host map entries of a site (contracts `hostMapEntrySchema`; Week 4 plan days 24 and 26): which of our hosts show
 * which version, and how. Written last by a publish, by a domain going live, and again when a domain changes.
 *
 * - The free address `{slug}.{platform domain}`: always, the whole site.
 * - A live domain in mode 1 (`full_site`) or the fallback (`subdomain`): the whole site.
 * - Mode 2 (`folder_proxy`): `/blog` and `/offers` from the snapshot, every other path from the client's own server. When
 *   that server is no longer a public address (`verification` failed), the entry has no origin: only the two folders.
 * - Mode 3 (`folder_rewrite`): our host for the domain (`fwd--…`), the two folders; the client's server forwards to it.
 *
 * Canonical address: a live mode 1 domain when there is one (the first to go live), else each host's own (a folder mode
 * domain is always its own: its folders live there).
 *
 * Only addresses this business holds live (D38, `domain_claims`) get an entry: one that another business took while this
 * one was locked for deletion is never written again.
 */
import { hostMapEntrySchema, type HostMapEntry } from '@marketing-os/contracts';
import { rewriteHostFor } from '@marketing-os/connector-vercel';
import type { TenantTransaction } from '@marketing-os/db';
import type { SitesPublishedStorage } from '@marketing-os/storage';

type Db = Pick<TenantTransaction, 'site' | 'siteVersion' | 'siteDomain' | 'domainClaim'>;

/** Every host a domain row may have an entry under: the domain, or our host for its rewrite rule. */
export function hostOfDomain(
  domain: { domain: string; mode: string },
  platformDomain: string,
): string {
  return domain.mode === 'folder_rewrite'
    ? rewriteHostFor(domain.domain, platformDomain)
    : domain.domain;
}

/** The entries of the site's live version; empty when nothing is published. */
export async function siteHostEntries(
  db: Db,
  siteId: string,
  platformDomain: string,
  at: Date,
): Promise<HostMapEntry[]> {
  const site = await db.site.findFirst({ where: { id: siteId, deletedAt: null } });
  if (site === null || site.liveVersionId === null) return [];
  const version = await db.siteVersion.findFirst({ where: { id: site.liveVersionId } });
  if (version === null) return [];
  const held = new Set(
    (await db.domainClaim.findMany({ where: { status: 'live' }, select: { domain: true } })).map(
      (claim) => claim.domain,
    ),
  );
  const domains = (
    await db.siteDomain.findMany({
      where: { siteId, live: 'live' },
      orderBy: [{ liveAt: 'asc' }, { domain: 'asc' }],
    })
  ).filter((d) => held.has(d.domain));
  const main = domains.find((d) => d.mode === 'full_site');
  const updatedAt = at.toISOString();
  const entry = (
    host: string,
    serve: 'full_site' | 'folder',
    originHost: string | null,
    canonicalHost: string,
  ) =>
    hostMapEntrySchema.parse({
      host,
      siteId,
      versionNumber: version.number,
      serve,
      originHost,
      canonicalOrigin: `https://${canonicalHost}`,
      updatedAt,
    });

  const freeHost = `${site.slug}.${platformDomain}`;
  const entries = held.has(freeHost)
    ? [entry(freeHost, 'full_site', null, main?.domain ?? freeHost)]
    : [];
  for (const d of domains) {
    switch (d.mode) {
      case 'full_site':
      case 'subdomain':
        entries.push(entry(d.domain, 'full_site', null, main?.domain ?? d.domain));
        break;
      case 'folder_proxy':
        entries.push(
          entry(d.domain, 'folder', d.verification === 'failed' ? null : d.originHost, d.domain),
        );
        break;
      case 'folder_rewrite':
        entries.push(entry(rewriteHostFor(d.domain, platformDomain), 'folder', null, d.domain));
        break;
    }
  }
  return entries;
}

export async function writeHostEntries(
  sites: Pick<SitesPublishedStorage, 'putHost'>,
  entries: readonly HostMapEntry[],
): Promise<void> {
  for (const entry of entries) {
    await sites.putHost(entry.host, new TextEncoder().encode(JSON.stringify(entry)));
  }
}

/** Every host the business's sites may have entries under, published or not. */
export async function allHostsOfBusiness(
  db: Pick<TenantTransaction, 'site' | 'siteDomain'>,
  platformDomain: string,
): Promise<string[]> {
  const sites = await db.site.findMany({ select: { slug: true } });
  const domains = await db.siteDomain.findMany({ select: { domain: true, mode: true } });
  return [
    ...sites.map((s) => `${s.slug}.${platformDomain}`),
    ...domains.map((d) => hostOfDomain(d, platformDomain)),
  ];
}
