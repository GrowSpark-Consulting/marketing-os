# Storage conventions (for the media library and any module that stores files)

Written for Developer B (media library, D22) and anyone adding a file feature. The rules come from
CLAUDE.md ("Files go only through `packages/storage`"), D20 (file storage), D21 (media public address)
and D22 (media library ownership). Contacts import/export (D24) and brochures (D17) follow them; use
them as worked examples:

- API: `apps/api/src/routes/contact-imports.ts`, `contact-exports.ts`, `brain-brochures.ts`.
- Worker: `apps/worker/src/jobs/contacts/import.ts` (first-bytes check, zip limits), `export.ts`
  (writing a temporary file and a signed link).

## 1. Only `packages/storage` talks to object storage

- Use the `Storage` interface from `@marketing-os/storage` (`deps.storage` in API routes and worker
  handlers). Never import the AWS SDK, never read `STORAGE_*` yourself.
- Every method acts on the **business of the current context** (`getContext()`): you never pass a
  business ID, and you cannot reach another business's prefix.

## 2. Keys: server-chosen, under the business prefix, never returned

- Pattern for durable files: `businesses/{businessId}/{area}/{objectId}/{name}`.
- Pattern for temporary files (files-temp, decided 26 Dec 2026):
  `{area}/businesses/{businessId}/{objectId}/{name}`, with `area` = `imports`, `import-reports` or
  `exports`. The area comes first because bucket lifecycle rules filter by key prefix only.
  - `area`: one of `STORAGE_AREAS` (`media`, `media-incoming`, `brochures`, `imports`,
    `import-reports`, `exports`). The area fixes both the bucket and the layout; `buildObjectKey`
    picks the right one, and `parseObjectKey` refuses an area in the other layout. A new area is a
    one-line change in `packages/storage/src/keys.ts` (Developer A reviews); a new temporary area
    also needs a lifecycle rule in `TEMP_LIFECYCLE_RULES` (a unit test fails without one).
  - `objectId`: the UUID v7 of the row the file belongs to (e.g. the media asset ID).
  - `name`: a fixed name you choose, e.g. `original.jpg`, `thumb-320.webp`.
- **Never the user's file name** in a key. Store it in a column for display, and pass it as
  `fileName` to `createDownload` so the browser saves the file under it.
- **Never return a key from the API.** Store it in the row (`storage_key`), return URLs only.
- A key read from the database is checked before use: `ownStorageKey(row.storageKey)` in apps/api
  (`apps/api/src/services/storage-keys.ts`) turns a key of another business into 404.

## 3. Buckets

| Bucket (per environment and instance) | Areas                                  | Read by                                               | Lifecycle (backup to our jobs)                          |
| ------------------------------------- | -------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------- |
| `<instance>-<env>-media-public`       | `media`                                | Anyone, on the public address (D21), `publicUrl(key)` | none (D22: our job removes deleted media after 30 days) |
| `<instance>-<env>-files-private`      | `media-incoming`, `brochures`          | Only through signed links, 15 minutes                 | none (durable private files)                            |
| `<instance>-<env>-files-temp`         | `imports`, `import-reports`, `exports` | Only through signed links, 15 minutes                 | `exports/` 1 day; `imports/`, `import-reports/` 7 days  |

The area decides the bucket; you never choose a bucket. Our clean-up jobs (`contacts.export_cleanup`, `contacts.file_cleanup`
after 1 day, `contacts.import_cleanup` after 7 days, both through `scheduleTask`) stay the first line;
the lifecycle rules only catch what a stopped job would leave behind. Locally the rules are applied by
`pnpm infra:up` / `pnpm storage:setup`; on R2 by the instance runbook (`infra/new-instance.md`).

Something that must outlive 7 days never goes in files-temp. Brochures and other durable private
files stay in files-private; media stays as D22 describes.

## 4. Uploads: signed PUT, type and size checked first

1. `POST …` creates the row, then calls
   `storage.createUpload({ area, objectId, name, contentType, sizeBytes, allowed })`.
   - `allowed` is your module's list of `FileTypeRule` (type, extensions, max size). A type or size
     outside it is refused before anything is signed (400 with `file_type_not_allowed`,
     `extension_mismatch` or `file_too_large`).
   - Call `createUpload` **before** writing the row when you can: with storage not configured it
     throws 503 and nothing is left behind.
2. Return `{ <row>, upload: { url, method: 'PUT', headers, expiresAt } }`. The browser sends exactly
   those headers: Content-Type and Content-Length are signed, so a different type or size is refused
   by the bucket. Links last 15 minutes.
3. `POST …/{id}/complete`: `storage.confirmUpload(key, sizeBytes)` (null = not uploaded or wrong
   size), then queue the job that checks the file.
4. **The worker checks the real type from the first bytes** (`storage.readHead(key, 16)` or the
   whole file): a PNG renamed `.jpg`, a PDF renamed `.csv` is refused. For anything that is a ZIP
   inside (`.docx`, `.xlsx`), run `checkZip` (`apps/worker/src/jobs/zip-check.ts`) first: entry
   count, uncompressed size per entry and in total.
5. Schedule a clean-up for uploads that never complete (`scheduleTask`, shown in Module 6).

## 5. Downloads

- Private files: `storage.createDownload(key, { fileName })` → `{ url, fileName, expiresAt }`,
  15 minutes. Make a new link each time the user asks; never store links.
- Public media: `storage.publicUrl(key)`, a full URL built by the server.
- Files the worker writes: `storage.write({ area, objectId, name, contentType }, bytes)` returns the
  key to store.
- Large files (videos) are never held whole: read with `storage.readRange(key, start, length)`, write with
  `storage.writePieces({ area, objectId, name, contentType }, pieces)` in pieces of `WRITE_PIECE_BYTES`.

## 6. Deleting

- `storage.delete(key)` for one object, `storage.deleteObject(area, objectId)` for every object of a
  row. Soft delete first; remove objects from a scheduled job (D22: media after 30 days).
- "Delete my data" and business hard delete remove `businesses/{businessId}/` in files-private and
  media-public, and `{area}/businesses/{businessId}/` for each temporary area in files-temp
  (Developer A's job).

## 7. When storage is not configured

All or none: with `STORAGE_ENDPOINT` set, every other `STORAGE_*` value is required, including the
three different bucket names (`STORAGE_PUBLIC_BUCKET`, `STORAGE_PRIVATE_BUCKET`,
`STORAGE_TEMP_BUCKET`); an incomplete set stops the API and worker at start-up.
Without `STORAGE_ENDPOINT`, `createStorageFromEnv` returns a storage
whose every call throws `ServiceUnavailableError`: file routes answer **503 `SERVICE_UNAVAILABLE`**
and the rest of the app works. Locally, `pnpm infra:up` starts MinIO (port 9100) and `.env.example`
has the values. Tests can pass `createUnavailableStorage()` to check the 503 path.

## 8. Logging

Never log or put in the activity log a key, a signed URL or the user's file name. Log IDs, the
content type, the size and counts.
