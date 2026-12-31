/** sitemap.xml per host: the pages search engines may list, at their canonical addresses. Not in `folder` mode (the client's). */
import { buildSitemap } from '../../lib/sitemap';
import { currentSite } from '../../lib/site';

export async function GET(): Promise<Response> {
  const site = await currentSite();
  if (site.kind !== 'site' || site.entry.serve === 'folder') {
    return new Response('Not found', {
      status: site.kind === 'unavailable' ? 503 : 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  return new Response(buildSitemap(site.entry, site.snapshot), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
}
