# Media library: proposed contract and tables (Week 2, day 12)

From: Developer B (owner) · Reviewer: Developer A · Status: **proposal for review**, 17 Dec 2026

Kickoff decision 0.8: B owns the media library end to end (screens, API, tables, R2 uploads); A owns
the shared R2 signing and key-prefix conventions. The screens are built
(`apps/web/src/components/media/`, `/design` "Week 2, Day 12"). This document proposes the module
contract and the tables. **No code under `packages/` or `apps/api` has been written.** It waits for:

- A's answers in `contract-requests/r2-storage-conventions.md` (signing helper, buckets, CORS, where
  B's routes and worker job live, image library);
- the media public address decision (the Week 2 plan calls it "D10"; it needs its own number,
  because `docs/decisions/D10` is row-level security);
- A's review of this document.

Source: Week 2 Backend Plan, day 12; `docs/DEV-B-EXECUTION-PLAN.md` day 12; CLAUDE.md rules 2, 3, 5,
8, 10, 11, 17, 18, 19, 23.

---

## 1. Flow

1. **Ask to upload.** `POST /api/v1/businesses/{businessId}/media/uploads` with `fileName`,
   `contentType`, `sizeBytes` and an optional `folderId`. The server checks the type and size,
   creates a `media_assets` row (`status: uploading`), chooses the key and returns a signed upload
   link. `idempotent: true` (D15).
2. **Upload.** The browser PUTs the file straight to R2 (`media-public`), reporting byte progress.
   The upload can be cancelled; the row stays `uploading` and is cleaned up (point 6).
3. **Complete.** `POST …/media/{mediaId}/complete`. The server checks that the object exists and
   its size matches, sets `status: processing` and writes a `media.process` job in the same
   transaction (outbox, `enqueueInTransaction`).
4. **Process.** The worker reads the first bytes and checks the **real** type against the declared
   one. If they match, it reads the dimensions, makes thumbnails and sets `status: ready`. If they
   don't (for example a `.png` that is really a PDF), it sets `status: failed` with a reason the user
   can read, and deletes the object.
5. **Use.** The list returns ready, processing and failed items. Ready items carry the public URL
   (from the media address) and the thumbnail URL.
6. **Clean-up.** A scheduled job (recorded in `scheduled_tasks`, rule 8) removes `uploading` rows
   older than 24 hours and their objects, and removes the objects of items soft-deleted more than
   30 days ago (undo window to confirm).

## 2. Limits

| Kind   | Types                                                            | Max size | Source              |
| ------ | ---------------------------------------------------------------- | -------- | ------------------- |
| Image  | JPEG, PNG, WebP, GIF                                             | 10 MB    | Week 2 plan, day 12 |
| Video  | MP4                                                              | 200 MB   | Week 2 plan, day 12 |
| Text   | Alt text 300 chars                                               |          | **proposed** (B)    |
| Tags   | 20 per item, 40 chars                                            |          | **proposed** (B)    |
| Folder | Name 60 chars, unique per business (case-insensitive), one level |          | **proposed** (B)    |

Limits are data (rule 7): kept in the module contract's constants for V1 and moved to plan
settings when plans arrive. The screens take formats and limits as props.

## 3. Contract: `packages/contracts/src/modules/media/` (B-owned)

Zod schemas; every response shaped by a schema (rule 10). JSON camelCase, dates ISO UTC.

```ts
MediaKind = 'image' | 'video'
MediaStatus = 'uploading' | 'processing' | 'ready' | 'failed'   // list hides 'uploading'

MediaAsset {
  id: uuid; kind: MediaKind; status: MediaStatus;
  fileName: string;            // the user's file name, display only
  contentType: string; sizeBytes: number;
  width: number | null; height: number | null; durationMs: number | null;
  url: string | null;          // public URL once ready
  thumbnailUrl: string | null; // 320 px wide WebP once ready
  altText: string; tags: string[]; folderId: uuid | null;
  failureReason: string | null; // plain words, for the user
  createdAt: string; updatedAt: string;
}

MediaFolder { id: uuid; name: string; createdAt: string }
```

| Route (`/api/v1/businesses/{businessId}/…`) | Body / query                                                    | Returns                                                              | Permission              |
| ------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------- |
| `POST media/uploads`                        | `fileName`, `contentType`, `sizeBytes`, `folderId?`             | `{ media: MediaAsset, upload: { url, method, headers, expiresAt } }` | `drafts.write`          |
| `POST media/{id}/complete`                  | none                                                            | `MediaAsset` (`processing`)                                          | `drafts.write`          |
| `GET media`                                 | `folderId?`, `kind?`, `tag?`, `cursor?`, `limit?` (20, max 100) | `{ data: MediaAsset[], nextCursor }`                                 | `business.read`         |
| `GET media/{id}`                            |                                                                 | `MediaAsset`                                                         | `business.read`         |
| `PATCH media/{id}`                          | `altText?`, `tags?`, `folderId?` (null = no folder)             | `MediaAsset`                                                         | `drafts.write`          |
| `DELETE media/{id}`                         |                                                                 | 204                                                                  | Admin and above (see 7) |
| `GET media/tags`                            |                                                                 | `{ data: string[] }` (distinct, sorted)                              | `business.read`         |
| `GET media/folders`                         |                                                                 | `{ data: MediaFolder[] }`                                            | `business.read`         |
| `POST media/folders`                        | `name`                                                          | `MediaFolder` (409 `CONFLICT` if the name exists)                    | `drafts.write`          |

Errors use the one format (rule 25). Another business's ID is 404 (rule 4). A wrong type or size at
step 1 is `VALIDATION_ERROR` with `details` naming the field; R2 down is `SERVICE_UNAVAILABLE`.
Renaming and deleting folders are left for later (not in the day 12 plan).

## 4. Tables: `packages/db/prisma/schema/b-media.prisma` (B-owned)

```prisma
enum MediaKind { image video }
enum MediaStatus { uploading processing ready failed }

model MediaFolder {
  businessId String   @map("business_id") @db.Uuid
  id         String   @id @default(uuid(7)) @db.Uuid
  name       String   @db.VarChar(60)
  createdAt  DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt  DateTime @default(now()) @updatedAt @map("updated_at") @db.Timestamptz(3)

  // ON DELETE CASCADE (D11): folders are business content, removed with the business.
  business Business     @relation(fields: [businessId], references: [id], onDelete: Cascade, onUpdate: Restrict)
  assets   MediaAsset[]

  @@unique([businessId, id])       // parent of the composite key (D12)
  @@index([businessId, createdAt])
  @@map("media_folders")
}
// Plus a unique index on (business_id, lower(name)) in the migration SQL.

model MediaAsset {
  businessId      String      @map("business_id") @db.Uuid
  id              String      @id @default(uuid(7)) @db.Uuid
  folderId        String?     @map("folder_id") @db.Uuid
  kind            MediaKind
  status          MediaStatus @default(uploading)
  fileName        String      @map("file_name") @db.VarChar(255)
  contentType     String      @map("content_type") @db.VarChar(100)
  sizeBytes       BigInt      @map("size_bytes")
  /// Server-chosen key under businesses/{businessId}/; never returned by the API.
  storageKey      String      @map("storage_key") @db.VarChar(500)
  thumbnailKey    String?     @map("thumbnail_key") @db.VarChar(500)
  width           Int?
  height          Int?
  durationMs      Int?        @map("duration_ms")
  altText         String      @default("") @map("alt_text") @db.VarChar(300)
  tags            String[]    @default([]) @db.VarChar(40)
  failureReason   String?     @map("failure_reason") @db.VarChar(300)
  /// Who uploaded. Not a foreign key (users are global; history keeps the ID).
  createdByUserId String?     @map("created_by_user_id") @db.Uuid
  deletedAt       DateTime?   @map("deleted_at") @db.Timestamptz(3)
  createdAt       DateTime    @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt       DateTime    @default(now()) @updatedAt @map("updated_at") @db.Timestamptz(3)

  business Business     @relation(fields: [businessId], references: [id], onDelete: Cascade, onUpdate: Restrict)
  // Composite key (D12). Deleting a folder is refused while it holds items (Restrict, never SetNull,
  // which would clear business_id); the API moves items to "no folder" first.
  folder   MediaFolder? @relation(fields: [businessId, folderId], references: [businessId, id], onDelete: Restrict, onUpdate: Restrict)

  @@unique([businessId, id])
  @@index([businessId, deletedAt, createdAt(sort: Desc), id(sort: Desc)])   // list + cursor
  @@index([businessId, folderId])
  @@index([businessId, kind])
  @@map("media_assets")
}
// Plus a GIN index on tags in the migration SQL (tag filter), and a CHECK that status 'failed'
// has a failure_reason.
```

Points for review:

- **`onDelete: Cascade` from `Business`.** Media is business content, not history, so it goes with
  the business; the R2 objects are removed by the business-deletion job (r2 request item 17).
- **Tags as a `text[]` column**, not a tag table: the plan needs filter and edit only; the V1 domain
  list names `MediaTag`, so a table can come later with a two-release migration if tags get
  settings of their own.
- **One level of folders.** Nested folders are not in the plan.
- **`Business` relation fields.** A-owned `a-business.prisma` needs the back-relations
  (`mediaAssets`, `mediaFolders`). Prisma requires them in the same schema, so A adds two lines in
  A's file, or both go in one reviewed pull request. A to choose.

## 5. Worker job: `media.process`

Defined with `jobType('media.process')` + `defineJob(...)` (D14); payload `{ businessId, mediaId }`
only. Steps: load the row through `ctx.db`; read the first bytes and detect the type (a magic-byte
library such as `file-type`); compare with the declared kind and allowed list; images: read the
dimensions and write a 320 px WebP thumbnail (`sharp`); videos: duration and a poster frame need
`ffmpeg`, so for V1 a video gets no thumbnail and the screen shows a "Video" placeholder, unless A
agrees to add `ffmpeg` to the worker image. GIFs keep their first frame as the thumbnail. Retries:
3 with backoff; after the last, `failed` with "We could not prepare this file. Try uploading it
again." Every status change is logged in the activity log as a system actor (rule 18).

## 6. Activity log

Upload completed, alt text/tags/folder changed, deleted: one entry each, actor = the user, with the
media ID and file name (no file content).

## 7. Roles

| Action                            | Owner | Admin | Editor | Viewer |
| --------------------------------- | ----- | ----- | ------ | ------ |
| See the library                   | ✓     | ✓     | ✓      | ✓      |
| Upload, edit alt text/tags/folder | ✓     | ✓     | ✓      |        |
| Create folders                    | ✓     | ✓     | ✓      |        |
| Delete media                      | ✓     | ✓     | ?      |        |

Delete is **proposed Admin and above** (no permission in `shared/permissions.ts` means exactly that
for content; `business.settings` is the nearest, A to say) (a deleted image disappears from ads, pages and posts that
use it). The D2 table lets Editors edit drafts but does not cover deleting shared assets: Raja to
confirm. The screens take `canEdit` and `canDelete` separately so either answer works.

## 8. Tests (rule 23)

- Every route: success, invalid input, wrong role, another business's ID (404).
- A file with a fake extension (PDF bytes named `.png`) ends `failed` and its object is removed.
- One business cannot complete, read, edit or delete another business's media, and cannot get a
  signed link under another business's prefix.
- A size over the limit is refused at step 1; a completed object whose size differs is refused at
  step 3.
- Cursor pagination is stable with equal `createdAt` values (UUID v7 tie-break).
- Schema guard test passes (business_id first in every index, composite key, explicit `onDelete`).

## 9. What the screens already assume

`MediaLibrary`, `MediaUpload` and `MediaDetailsDialog` take the asset list, folders, tags, filters
and callbacks. The adapter will map `MediaAsset` above to the view model in
`components/media/media-model.ts`, which differs only in leaving out `uploading` items,
`contentType` and `updatedAt`. Upload progress comes from the browser's PUT, not the server; there
is no server percentage and no time estimate.
