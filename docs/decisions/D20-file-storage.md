# D20: File storage (`packages/storage`)

**Status:** Decided, 18 Dec 2026 (Week 2, day 8). Interface and key rules on day 8; implementation on
day 12. Owner: Developer A (DEV-A/DEV-B plans section 0, item 8: A owns the shared signing and key
conventions; B owns the media library).

## Decision

1. **One package, `packages/storage`**, is the only code that talks to object storage and reads its
   credentials. Cloudflare R2 on staging and production; **MinIO** (S3-compatible) in
   `infra/docker-compose.yml` for local development and CI. No Cloudflare account exists yet.
2. **Business scope comes from the context.** The package adds `businesses/{businessId}/` itself from
   the request or job context; callers pass an area, the row's UUID and a fixed object name. Every key
   passed in is checked against the context's business (another business's key → 404).
3. **Keys are server-chosen:** `businesses/{businessId}/{area}/{objectId}/{name}`. Never the user's
   file name (kept in the database for display), never sent to the browser. Areas: `media` (public),
   `media-incoming`, `brochures`, `imports`, `exports` (private). New areas are added in the package.
4. **Two buckets per environment** (and per client instance): public (checked media for customer
   sites and ads, served from the D21 address) and private (everything else, signed links only).
   Names: `<instance>-<env>-media-public`, `<instance>-<env>-files-private`.
5. **Uploads:** presigned PUT signing Content-Type and Content-Length (R2 does not support presigned
   POST policies, so the size is fixed, not a range); type and size are checked against the module's
   list before signing; links last 15 minutes. After upload the module confirms the object exists with
   the declared size, and the worker checks the real type from the first bytes.
6. **Downloads:** private files through signed GET links (15 minutes, with the download file name);
   public media through plain URLs built by the server. Responses carry URLs, never keys.
7. **CORS** on both buckets allows only our web app's origins (local, staging, production), methods
   PUT and GET, header Content-Type, exposes ETag. Written down in `infra/` on day 12.
8. **Environment variables** (platform config, CLAUDE.md rule 6), added to `.env.example` on day 12:
   `STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`,
   `STORAGE_PUBLIC_BUCKET`, `STORAGE_PRIVATE_BUCKET`, `STORAGE_PUBLIC_BASE_URL`.
9. **Deleting:** a module's soft delete hides the row at once; a scheduled job (registered in
   `scheduled_tasks`) removes the objects after the 30-day undo window; "delete my data" and business
   hard delete remove them at once. Removing a whole business prefix belongs only to the business
   hard-delete job (D11 item 4).
