/**
 * robots.txt per host: the sitemap of a site we serve; a host we do not serve lets nothing be listed. A host in `folder`
 * mode keeps the client's own robots.txt (passed on to their server from Day 26).
 */
import { canonicalUrl } from '../../lib/pages';
import { currentSite } from '../../lib/site';

export async function GET(): Promise<Response> {
  const site = await currentSite();
  if (site.kind === 'site' && site.entry.serve === 'folder') {
    return new Response('Not found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  const body =
    site.kind === 'site'
      ? `User-agent: *\nAllow: /\n\nSitemap: ${canonicalUrl(site.entry, '/sitemap.xml')}\n`
      : 'User-agent: *\nDisallow: /\n';
  return new Response(body, {
    status: site.kind === 'unavailable' ? 503 : 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
}
