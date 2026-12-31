/**
 * Every page of every published site: the host says which site and version (host map), the path which page.
 * Built per request from the cached snapshot (`lib/site-loader.ts`); our API is never called.
 */
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SiteFooter, SiteHeader, WhatsappButton } from '../../components/site-chrome';
import { pathFromSegments } from '../../lib/host';
import { findPage } from '../../lib/pages';
import { pageMetadata, pageStructuredData, serializeJsonLd } from '../../lib/seo';
import { currentSite } from '../../lib/site';
import { SectionView } from '../../sections/section-view';

interface Props {
  params: Promise<{ path?: string[] }>;
}

/** Thrown when storage cannot be read and nothing good is cached; `error.tsx` shows it. */
class SiteUnavailableError extends Error {
  constructor() {
    super('This website cannot be shown right now.');
  }
}

async function resolve(props: Props) {
  const { path: segments } = await props.params;
  const site = await currentSite();
  if (site.kind === 'unavailable') throw new SiteUnavailableError();
  if (site.kind === 'not_found') notFound();
  const path = pathFromSegments(segments);
  const page = findPage(site.entry, site.snapshot, path);
  if (page === null) notFound();
  return { ...site, page, path };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { entry, snapshot, page } = await resolve(props);
  return pageMetadata(entry, snapshot, page);
}

export default async function SitePage(props: Props) {
  const { entry, snapshot, page, path } = await resolve(props);
  const structured = pageStructuredData(entry, snapshot, page);
  const firstIsHero = page.sections[0]?.content.type === 'hero';
  return (
    <>
      <a className="s-skip" href="#main">
        Skip to content
      </a>
      <SiteHeader snapshot={snapshot} path={path} folderOnly={entry.serve === 'folder'} />
      <main id="main">
        {!firstIsHero && (
          <div className="s-container s-page-title">
            <h1>{page.title}</h1>
          </div>
        )}
        {page.sections.map((section, index) => (
          <SectionView
            key={section.id}
            content={section.content}
            context={{ snapshot, page, first: index === 0 }}
          />
        ))}
      </main>
      <SiteFooter snapshot={snapshot} />
      <WhatsappButton number={snapshot.site.whatsappNumber} message={page.whatsappMessage} />
      {structured.map((item, index) => (
        <script
          key={index}
          type="application/ld+json"
          // Our own JSON with every "<" escaped (lib/seo.ts), the way the Next.js docs add JSON-LD.
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(item) }}
        />
      ))}
    </>
  );
}
