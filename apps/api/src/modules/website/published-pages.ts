/**
 * The pages visitors can open now (Week 4 plan day 27; contract `publishedPageLinkListSchema` of
 * modules/website/publishing.ts): the live version of each site, each page with its full address on the site's main
 * domain. The ad wizard (Meta, step 4) offers the landing and campaign pages; our ads add their UTM tags when they launch.
 */
import {
  publishedPageLinkListSchema,
  publishedPagesQuerySchema,
  pageKindSchema,
  type DomainMode,
  type PublishedPageLink,
} from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { parseInput, sendJson } from '../../http.js';
import { freeAddressOf } from './store.js';

const storedPagesSchema = z
  .array(z.object({ path: z.string(), title: z.string(), kind: pageKindSchema }))
  .catch([]);

/** Which live domain names a site's pages: the whole site first, then a folder of the client's site, then a subdomain. */
const MODE_ORDER: readonly DomainMode[] = [
  'full_site',
  'folder_proxy',
  'folder_rewrite',
  'subdomain',
];

export const listPublishedPagesHandler: RequestHandler = async (req, res) => {
  const query = parseInput(publishedPagesQuerySchema, req.query);
  const db = getContext().db;
  const sites = await db.site.findMany({
    where: { deletedAt: null, liveVersionId: { not: null } },
    select: { id: true, name: true, slug: true, liveVersionId: true },
    orderBy: { id: 'asc' },
  });
  const versionIds = sites.flatMap((s) => (s.liveVersionId === null ? [] : [s.liveVersionId]));
  const [versions, domains] = await Promise.all([
    db.siteVersion.findMany({
      where: { id: { in: versionIds } },
      select: { id: true, pages: true },
    }),
    db.siteDomain.findMany({
      where: { siteId: { in: sites.map((s) => s.id) }, live: 'live' },
      select: { siteId: true, domain: true, mode: true },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  const pagesOf = new Map(versions.map((v) => [v.id, storedPagesSchema.parse(v.pages)]));
  const data: PublishedPageLink[] = sites.flatMap((site) => {
    const main = domains
      .filter((d) => d.siteId === site.id)
      .sort((a, b) => MODE_ORDER.indexOf(a.mode) - MODE_ORDER.indexOf(b.mode))[0];
    const origin = main === undefined ? freeAddressOf(site.slug) : `https://${main.domain}`;
    return (pagesOf.get(site.liveVersionId ?? '') ?? [])
      .filter((page) => query.kind === 'all' || page.kind !== 'page')
      .map((page) => ({
        siteId: site.id,
        siteName: site.name,
        path: page.path,
        title: page.title,
        kind: page.kind,
        url: new URL(page.path, origin).toString(),
      }));
  });
  sendJson(res, publishedPageLinkListSchema, { data, nextCursor: null });
};
