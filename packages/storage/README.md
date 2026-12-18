# @marketing-os/storage

Business files in object storage: Cloudflare R2 on staging and production, MinIO (S3-compatible) in
Docker locally. Design and rules: [`docs/decisions/D20-file-storage.md`](../../docs/decisions/D20-file-storage.md).

Day 8 ships the **interface** (`Storage` in `src/storage.ts`) and the **key rules** (`src/keys.ts`,
tested). The implementation (`createStorage(...)`, buckets, CORS, MinIO in `infra/docker-compose.yml`,
the environment variables) lands on day 12.

- Keys: `businesses/{businessId}/{area}/{objectId}/{name}`, built by the server from the context's
  business; never the user's file name; never sent to the browser.
- Two buckets per environment: `public` (checked media only, D21 address) and `private` (brochures,
  imports, exports, unchecked media uploads; signed links only).
- Uploads: presigned PUT, Content-Type and Content-Length signed, 15 minutes. Downloads of private
  files: signed GET, 15 minutes.
- Only this package talks to the storage service and reads its credentials.
