# apps/sites: the customer site renderer

Shows customers' published websites (Week 4 plan day 25). Owner: Developer B.

- **What it reads:** only the sites-published bucket, through `@marketing-os/storage`'s read-only reader: the host map
  entry (`hosts/{host}.json`) and the snapshot it names (`sites/{siteId}/versions/{n}.json`). It never calls our API and
  has no database access, so a site stays up while the app is down.
- **Which site:** the request's `Host`, lower case, without port. Unknown host: "Site not found" (404).
- **Caching:** a host entry is read again every 15 seconds, so a publish or rollback shows within that time. Snapshots
  never change and stay in memory. When storage fails, or a new entry or snapshot does not parse, the last good version
  keeps being served (`src/lib/site-loader.ts`).
- **Pages:** the twelve section types in `src/sections/`, mobile first, from structured content only (no HTML in a
  snapshot). Every link is checked again with `isSafeHref`.
- **SEO:** title, description, canonical address (the main domain, else the free address), robots, share picture,
  `LocalBusiness` on the home page, `FAQPage` from FAQ sections, `/robots.txt` and `/sitemap.xml` per host.
- **Tracking:** the site's Meta Pixel and GA4 (page views; a sent form counts as a lead) and the WhatsApp button.
- **Forms:** post to `{apiOrigin}/api/v1/public/forms/{formId}/…` (contracts `forms.ts`); the endpoint is Day 27.

## Running it locally

1. Start MinIO and create the buckets (`pnpm storage:setup` at the root), then publish a site from the app.
2. Put these in `apps/sites/.env.local` (values as in the root `.env.example`): `STORAGE_ENDPOINT`, `STORAGE_REGION`,
   `STORAGE_SITES_BUCKET`, `SITES_READ_ACCESS_KEY_ID`, `SITES_READ_SECRET_ACCESS_KEY`.
3. `pnpm --filter @marketing-os/sites dev`, then open `http://{slug}.sites.localhost:3100` (browsers send
   `*.localhost` to your own computer).

`pnpm --filter @marketing-os/sites test` runs the loader, SEO and section tests; `lint`, `typecheck` and `format:check`
work as in apps/web.

## Not yet

- Hosts in `folder` mode show only `/blog` and `/offers`; passing the other paths to the client's server is Day 26.
- A script Content-Security-Policy with a nonce is part of the Day 28 security pass.
