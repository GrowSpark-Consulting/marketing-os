import type { HostMapEntry, SiteSnapshot } from '@marketing-os/contracts';
import { canonicalUrl, listedPages } from './pages';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildSitemap(entry: HostMapEntry, snapshot: SiteSnapshot): string {
  const lastModified = snapshot.publishedAt;
  const urls = listedPages(entry, snapshot)
    .map(
      (page) =>
        `  <url><loc>${escapeXml(canonicalUrl(entry, page.path))}</loc><lastmod>${escapeXml(lastModified)}</lastmod></url>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
