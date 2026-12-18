# D21: Public address for media on customer sites and ads

**Status:** Decided, 18 Dec 2026 (Week 2, day 8). This is the Week 2 Backend Plan's decision "D10"
(repo D10 is row-level security, so it gets a new number).

## Decision

1. **Production:** a custom domain such as `media.<platform-domain>` on the public media bucket, as the
   Week 2 plan recommends. On day 12, check in Cloudflare's current R2 docs whether that domain's DNS
   must sit on Cloudflare (free plan); if so, only that one domain moves there. No other Cloudflare
   hosting.
2. **Staging, until the platform domain exists:** the R2 bucket's temporary public address (the
   `r2.dev` development URL). It is for testing only (Cloudflare rate-limits it); production never
   uses it.
3. **The server builds every public URL** from `STORAGE_PUBLIC_BASE_URL` (D20) and the key; the API
   returns full URLs and the web app never joins addresses. Changing the address is a configuration
   change. Pages published on staging with the temporary address are republished after the switch.

## Day 9 note (18 Dec 2026)

Storage landed on day 9 (D20). `storage.publicUrl(key)` builds every public URL from
`STORAGE_PUBLIC_BASE_URL`; locally that is MinIO's public bucket
(`http://localhost:9100/growspark-local-media-public`). The custom domain and the DNS check stay on
day 12.
