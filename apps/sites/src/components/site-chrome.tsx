/** The parts around every page: the header with the menu, the footer and the WhatsApp button. */
import Link from 'next/link';
import type { SiteSnapshot } from '@marketing-os/contracts';
import { WhatsappIcon } from './icons';
import { Picture } from './picture';
import { SiteLink } from './site-link';
import { isInFolders } from '../lib/host';
import { whatsappUrl } from '../lib/pages';

function MenuLinks({ menu, path }: { menu: SiteSnapshot['menu']; path: string }) {
  return (
    <ul>
      {menu.map((item) => (
        <li key={item.path}>
          <SiteLink href={item.path}>
            <span aria-current={item.path === path ? 'page' : undefined}>{item.title}</span>
          </SiteLink>
        </li>
      ))}
    </ul>
  );
}

/**
 * `folderOnly`: a domain in folder mode, where only `/blog` and `/offers` are ours; the menu then shows only those pages
 * (the client's own site has its own menu).
 */
export function SiteHeader({
  snapshot,
  path,
  folderOnly = false,
}: {
  snapshot: SiteSnapshot;
  path: string;
  folderOnly?: boolean;
}) {
  const logo = snapshot.site.theme.logo;
  const menu = folderOnly ? snapshot.menu.filter((item) => isInFolders(item.path)) : snapshot.menu;
  return (
    <header className="s-header">
      <div className="s-container s-header-inner">
        <Link href="/" className="s-brand">
          {logo === null ? (
            snapshot.site.name
          ) : (
            <Picture
              image={{ ...logo, alt: snapshot.site.name }}
              className="s-logo"
              sizes="160px"
              eager
            />
          )}
        </Link>
        {menu.length > 0 && (
          <>
            <nav aria-label="Main" className="s-nav-wide">
              <MenuLinks menu={menu} path={path} />
            </nav>
            <details className="s-menu">
              <summary aria-label="Menu">
                <span aria-hidden="true">☰</span>
              </summary>
              <nav aria-label="Main">
                <MenuLinks menu={menu} path={path} />
              </nav>
            </details>
          </>
        )}
      </div>
    </header>
  );
}

export function SiteFooter({ snapshot }: { snapshot: SiteSnapshot }) {
  const business = snapshot.business;
  const year = new Date(snapshot.publishedAt).getUTCFullYear();
  return (
    <footer className="s-footer">
      <div className="s-container">
        <p>
          <strong>{business.name}</strong>
        </p>
        {business.address !== null && <p className="s-pre">{business.address}</p>}
        <p className="s-muted">
          © {year} {business.name}
        </p>
      </div>
    </footer>
  );
}

export function WhatsappButton({ number, message }: { number: string | null; message: string }) {
  if (number === null) return null;
  return (
    <a
      className="s-whatsapp-float"
      href={whatsappUrl(number, message)}
      rel="noopener noreferrer"
      aria-label="Chat on WhatsApp"
      data-track="whatsapp"
    >
      <WhatsappIcon />
    </a>
  );
}
