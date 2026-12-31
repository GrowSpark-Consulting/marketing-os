/** Page metadata and structured data (Week 4 plan day 25, "SEO basics"; FAQ markup from FAQ sections). */
import type { Metadata } from 'next';
import type { HostMapEntry, PublishedPage, SiteSnapshot } from '@marketing-os/contracts';
import { canonicalUrl } from './pages';
import { richTextToPlain } from './rich-text';

export function pageMetadata(
  entry: HostMapEntry,
  snapshot: SiteSnapshot,
  page: PublishedPage,
): Metadata {
  const title =
    page.seo.title.trim() === '' ? `${page.title} | ${snapshot.site.name}` : page.seo.title;
  const description = page.seo.description.trim() === '' ? undefined : page.seo.description;
  const url = canonicalUrl(entry, page.path);
  const image = page.seo.shareImage ?? snapshot.site.theme.logo;
  return {
    title,
    description,
    alternates: { canonical: url },
    robots: page.seo.noIndex ? { index: false, follow: false } : { index: true, follow: true },
    openGraph: {
      type: 'website',
      url,
      title,
      description,
      siteName: snapshot.site.name,
      images:
        image === null
          ? undefined
          : [{ url: image.src, width: image.width, height: image.height, alt: image.alt }],
    },
    icons: snapshot.site.theme.logo === null ? undefined : { icon: snapshot.site.theme.logo.src },
  };
}

type JsonLd = Record<string, unknown>;

/** The business (on the home page) and the page's questions and answers. */
export function pageStructuredData(
  entry: HostMapEntry,
  snapshot: SiteSnapshot,
  page: PublishedPage,
): JsonLd[] {
  const items: JsonLd[] = [];
  if (page.path === '/') {
    const business = snapshot.business;
    const localBusiness: JsonLd = {
      '@context': 'https://schema.org',
      '@type': 'LocalBusiness',
      name: business.name,
      url: canonicalUrl(entry, '/'),
    };
    if (business.phone !== null) localBusiness.telephone = business.phone;
    if (business.email !== null) localBusiness.email = business.email;
    if (business.address !== null) {
      localBusiness.address = {
        '@type': 'PostalAddress',
        streetAddress: business.address,
        ...(business.city === null ? {} : { addressLocality: business.city }),
      };
    }
    if (snapshot.site.theme.logo !== null) localBusiness.image = snapshot.site.theme.logo.src;
    items.push(localBusiness);
  }
  const questions = page.sections.flatMap((section) =>
    section.content.type === 'faq' ? section.content.items : [],
  );
  if (questions.length > 0) {
    items.push({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: questions.map((item) => ({
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: { '@type': 'Answer', text: richTextToPlain(item.answer) },
      })),
    });
  }
  return items;
}

/**
 * JSON for a `<script type="application/ld+json">`. `<`, `>`, `&` and the two line separators are written as `\u` escapes,
 * so text from a snapshot can never close the script element.
 */
export function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
