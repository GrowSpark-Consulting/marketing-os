/**
 * From a host name to the business whose website is shown there (Week 6; D38). A visitor's request names a host, not a
 * business, so this is a read across businesses: a narrow subpath, `@marketing-os/db/site-hosts`, which ESLint and the
 * import guard allow in apps/api and apps/worker only (approved exception, CLAUDE.md rule 8).
 *
 * What it touches: `business_id` and `site_id` of the one live claim of that host, and whether its business is there and
 * is not being deleted. Everything else is read in that business's own context.
 */
import { databaseClientOf, type Database } from './database.js';
import { normaliseHost } from './host-name.js';

export interface SiteHost {
  businessId: string;
  /** The website module's ID; null: claimed without a site. */
  siteId: string | null;
}

export interface SiteHostStore {
  /** Null for everything that must not be shown: unknown, not live, released, or a business that is being deleted. */
  resolveBusinessByHost(host: string): Promise<SiteHost | null>;
}

export function createSiteHostStore(database: Database): SiteHostStore {
  const prisma = databaseClientOf(database);
  return {
    async resolveBusinessByHost(host) {
      const domain = normaliseHost(host);
      if (domain === null) return null;
      return prisma.domainClaim.findFirst({
        where: {
          domain,
          status: 'live',
          business: { deletedAt: null, deletionDueAt: null },
        },
        select: { businessId: true, siteId: true },
      });
    },
  };
}
