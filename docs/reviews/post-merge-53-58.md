# Post-merge review of Developer B's pull requests #51 to #58 (Developer A, 26 Dec 2026)

Reviewed on `main` at 79e2c97. Only #53 and #55 change files outside B's own paths (`apps/web`,
`docs/developer-b`); #51, #52, #54, #56, #57 and #58 touch only B's paths, so they were not reviewed
here beyond that check.

**Result:** no blocking problem. Nothing in A's code had to be fixed for these pull requests. Two small
suggestions for Developer B below. The CI problem found on the way (merges #54 to #56 were never fully
tested on `main`) is fixed in the Day 14 pull request, see docs/ops/cost-and-limits.md "How CI decides
what to run". All three now run on every push to `main` and passed in the Day 14 pull request's CI.

## #53: `.gitleaksignore` (ci: ignore the reviewed fake Meta test secret under its squash commit)

| Check                                         | Result                                                                                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The entry is one exact fingerprint, no glob   | Yes: `66e1673…:packages/connectors/meta/src/test-support.ts:generic-api-key:19`                                                                            |
| It matches only the fake fixture              | Yes: line 19 of that file at 66e1673 is the `TEST_APP_SECRET` constant, the recorded-response tests' fake app secret (D23); the value is not repeated here |
| A comment says why                            | Yes                                                                                                                                                        |
| The secret scan is green on `main` afterwards | Yes (run for 4fdf502 and every later push)                                                                                                                 |

## #55: media library clean-up (A-owned files: `apps/worker/src/jobs.ts`, `packages/queue`)

Files: `apps/worker/src/jobs.ts` (+1 line: register `media.cleanup`), `apps/worker/src/jobs.test.ts`
(+1 line), `packages/queue/src/index.ts` (exports), `packages/queue/src/jobs/media-process.ts`
(`mediaCleanupJob`, `MEDIA_UPLOAD_EXPIRY_MS`, `MEDIA_DELETED_FILES_KEPT_MS`), and B's handler
`apps/worker/src/jobs/media/cleanup.ts` with its integration test.

| Check                                                 | Result                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tenant safety: business context per job               | Yes. `defineJob(mediaCleanupJob, …)`: the payload extends `jobPayloadBaseSchema` (carries `businessId`), the worker sets the context, every read is `ctx.db.mediaAsset` (tenant client). No cross-business read, so no exception is needed.                                 |
| Payload holds IDs only (rule 8)                       | Yes: `businessId`, `mediaId`, `stage`.                                                                                                                                                                                                                                      |
| Scheduling rule                                       | Yes. Both stages are queued with `scheduleTask(tx, mediaCleanupJob, …)` in the same transaction as the row change (`apps/api/src/modules/media/handlers.ts`: upload created, item deleted), so they show in Module 6. No direct delayed or repeat job; the CI guard passes. |
| Deterministic job ID (no double run)                  | Yes: `media-cleanup-{stage}-{mediaId}`.                                                                                                                                                                                                                                     |
| Deletes only under the business's keys                | Yes. It calls `storage.deleteObject('media-incoming' or 'media', asset.id)`; packages/storage builds the prefix from the context's business and re-checks every listed key (`assertKeyInBusiness`).                                                                         |
| Idempotent                                            | Yes. `upload` stage: the state change is a conditional `updateMany` (only while `uploading`), and a retry after a storage outage finds the row already expired and deletes again (no-op). `files` stage: due check on `deletedAt`; deleting twice is harmless.              |
| Logs and activity without file names or personal data | Yes. No log lines; the activity entry `media.upload_expired` stores only `contentType`.                                                                                                                                                                                     |
| Tests                                                 | Yes: `apps/worker/src/jobs/media/cleanup.integration.test.ts` (unfinished upload removed, upload being processed kept, files removed after 30 days and not before, only for this business), job registry test updated.                                                      |

### Suggestions for Developer B (not blocking)

1. **Record the file removal.** `stage: files` deletes the public files but writes no activity entry
   and leaves nothing on the row to say the files are gone. Suggest a system activity entry
   (`media.files_deleted`, IDs only) and a `filesDeletedAt` column in `b-media.prisma`, like
   `contact_imports.files_deleted_at`, so support can tell "deleted, files kept" from "files gone".
2. **Rows of deleted media stay for ever.** After the files are removed the soft-deleted
   `media_assets` row (with `file_name`) stays. Fine for V1, but the business hard-delete and the
   "delete my data" path must remove it, and it must be in the business export (D25). Please confirm
   `b-media.prisma`'s delete rules cover it when the business is hard-deleted.

## Other checks while reviewing

- **S5 (old activity entries with file names, before #55):** decided 26 Dec 2026: leave them. Staging was
  never deployed; only local data has them.
- **The files-temp bucket** (decided 26 Dec 2026) does not change the media library: media keeps
  `media` (public) and `media-incoming` (private).
- **CODEOWNERS** added (`.github/CODEOWNERS`) from the ownership tables in both execution plans.
