import Link from 'next/link';
import { SiteFooter, SiteHeader } from '../components/site-chrome';
import { currentSite } from '../lib/site';

/** A path the site does not have (with the site's header), or a host that is not in the host map. */
export default async function NotFound() {
  const site = await currentSite();
  if (site.kind !== 'site') {
    return (
      <main className="s-container s-message">
        <h1>Site not found</h1>
        <p>There is no website at this address.</p>
      </main>
    );
  }
  return (
    <>
      <SiteHeader snapshot={site.snapshot} path="" />
      <main className="s-container s-message">
        <h1>Page not found</h1>
        <p>This page does not exist or has moved.</p>
        <p>
          <Link className="s-button" href="/">
            Go to the home page
          </Link>
        </p>
      </main>
      <SiteFooter snapshot={site.snapshot} />
    </>
  );
}
