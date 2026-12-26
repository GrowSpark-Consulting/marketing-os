# D20: File storage (`packages/storage`)

**Status:** Decided, 18 Dec 2026 (Week 2, day 8). Interface and key rules on day 8; implementation
**landed on day 9** (18 Dec 2026, moved forward from day 12 because the brochure upload needs it). Owner: Developer A (DEV-A/DEV-B plans section 0, item 8: A owns the shared signing and key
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
   PUT and GET, header Content-Type, exposes ETag. Written down in `infra/r2-cors.json` (day 9).
8. **Environment variables** (platform config, CLAUDE.md rule 6), in `.env.example` since day 9:
   `STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`,
   `STORAGE_PUBLIC_BUCKET`, `STORAGE_PRIVATE_BUCKET`, `STORAGE_PUBLIC_BASE_URL`.
9. **Deleting:** a module's soft delete hides the row at once; a scheduled job (registered in
   `scheduled_tasks`) removes the objects after the 30-day undo window; "delete my data" and business
   hard delete remove them at once. Removing a whole business prefix belongs only to the business
   hard-delete job (D11 item 4).

## Day 9 implementation notes (18 Dec 2026)

- **Code:** `createS3Storage({ config })` (AWS SDK v3, path-style addressing, which R2 and MinIO both
  accept), or `createStorageFromEnv(logger)` in the API and worker. Without `STORAGE_ENDPOINT` every
  call is 503 `SERVICE_UNAVAILABLE` (staging until the R2 account exists); an incomplete set of
  `STORAGE_*` variables stops the process at start-up. ESLint allows `@aws-sdk/*` only in
  `packages/storage`.
- **Isolation:** every method takes the business from the context; keys passed in are checked
  before any call to storage, and another business's (or a malformed, traversal or upper-case) key
  is `NotFoundError`. Tested against MinIO for sign, confirm, head, read, copy, delete and
  `deleteObject`.
- **Signing:** `PutObject` presigned with `signableHeaders: content-type, content-length`; a file of
  another size or type gets 403 from storage (tested). The SDK's default CRC32 checksums are off
  (`requestChecksumCalculation: 'WHEN_REQUIRED'`), so no checksum parameter ends up in a presigned
  URL. Links last 15 minutes by default, at most 1 hour. Private downloads carry
  `Content-Disposition: attachment` with the saved file name (ASCII fallback + UTF-8).
- **Local and CI image:** MinIO's own free images left Docker Hub in September 2026 and the project is
  archived, so we run **Chainguard's MinIO build** (`cgr.dev/chainguard/minio`, pinned by digest in
  `infra/docker-compose.yml` and CI; bump on purpose). It runs as root because its non-root user
  cannot initialise the data directory; it is local only and bound to 127.0.0.1. Host port 9100.
  `pnpm storage:setup` creates the buckets and the public-read policy (local endpoints only).
- **CORS:** MinIO has no per-bucket CORS; it uses `MINIO_API_CORS_ALLOW_ORIGIN` (local web app only).
  R2 uses `infra/r2-cors.json` on both buckets (runbook section 10).
- **Buckets per environment:** `growspark-<env>-files-private` and `growspark-<env>-media-public`
  (instance `growspark`).
- **Brochures (first user of storage, day 9):** key
  `businesses/{businessId}/brochures/{brochureId}/original.{pdf|docx|txt}`, stored on the row and
  never returned. The worker checks the real type from the first bytes and refuses a mismatch with
  the declared type (`wrong_type`).
  - PDF text uses `unpdf` (~3.1.0). Its bundled pdf.js has no `eval` or `new Function`.
  - DOCX uses `mammoth` (~1.13.1). Before it runs, our own zip check reads the central directory
    and inflates every entry with a size cap (zip bombs, lying sizes, Zip64, too many entries). So
    we do not depend on `jszip` directly (mammoth still uses it inside).
  - An encrypted Office file (OLE container) is `password_protected`.
  - An upload never completed is removed after an hour by `brain.brochure_cleanup`, scheduled
    through `scheduleTask` (rule 8).

## Update 26 Dec 2026: files-temp bucket (decided by the team, Day 14)

- A third bucket per environment, `<instance>-<env>-files-temp` (`STORAGE_TEMP_BUCKET`, all-or-none
  with the other `STORAGE_*` values), holds only temporary files: contact import uploads (`imports`),
  import error reports (`import-reports`) and contact exports (`exports`).
- Temporary keys are `{area}/businesses/{businessId}/{objectId}/{name}` so a lifecycle rule can expire
  each kind by prefix: `exports/` after 1 day, `imports/` and `import-reports/` after 7 days. Our
  clean-up jobs stay the first line.
- Brochures and other durable private files stay in files-private; media stays as D22 describes.
- Every other rule of this decision is unchanged: server-chosen keys, the business ID from the
  context, signed links only, the user's file name never in a key.
- Existing local rows that point at old-style keys (`businesses/{id}/imports/…`) simply answer 404;
  staging was never deployed, so there is nothing to migrate.
