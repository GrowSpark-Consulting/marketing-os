# Media library: how to verify it against real storage

For whoever checks the media library (D22) once object storage is available: locally (MinIO), on
staging or in production (Cloudflare R2). It needs no code change. Do not mark a step as passed unless you ran it
against that storage; a mock run or a green Vercel preview does not count.

## 1. Automatic: what CI runs on every pull request

CI starts PostgreSQL, Redis and MinIO and runs these files against them:

| File                                                                 | Covers                                                                                                                                        |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/modules/media/media.integration.test.ts`               | Every route: success, invalid input, wrong role, another business (404); signed upload refuses another type or size; 503 without storage      |
| `apps/worker/src/jobs/media/cleanup.integration.test.ts`             | Upload with the signed link, real type check, public copy without EXIF or GPS, thumbnail, clean-up of unfinished uploads and of deleted files |
| `apps/worker/src/jobs/media/process.test.ts`, `mp4-metadata.test.ts` | Rotation, animations, damaged files, retries, MP4 metadata                                                                                    |
| `packages/storage/src/s3-storage.integration.test.ts`                | The storage package itself                                                                                                                    |

Locally, with Docker:

```
pnpm infra:up
pnpm storage:setup
pnpm db:migrate
pnpm --filter @marketing-os/api exec vitest run src/modules/media
pnpm --filter @marketing-os/worker exec vitest run src/jobs/media
```

## 2. By hand: in the browser, against staging

Needs: the API and worker deployed with the `STORAGE_*` values, the bucket CORS from `infra/r2-cors.json`
with the web address, and one member per role. Use test pictures, not customer photos.

| #   | Do                                                                                            | Expect                                                                                                                         |
| --- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Upload a JPEG taken upright on a phone with location on                                       | Progress, then "Preparing", then the thumbnail, upright. In the network panel the PUT goes to the storage host, not to our API |
| 2   | Open the public image address in a private window, save it, run `exiftool` on it              | It opens without signing in; no GPS, camera or date-taken tags                                                                 |
| 3   | Upload an MP4 from a phone with location on; run `exiftool` on the public file                | It plays; no GPS or device tags; placeholder instead of a thumbnail                                                            |
| 4   | Rename a PDF to `photo.png` and upload it                                                     | "Not usable" with a reason; nothing at the public address                                                                      |
| 5   | Upload a PNG over 10 MB, and an `.exe`                                                        | Refused before the upload starts                                                                                               |
| 6   | Start a large upload and press Cancel; look again after 65 minutes                            | Never in the library; the `media-incoming/{id}` object is gone from the private bucket                                         |
| 7   | Alt text, tags and folder: save, reload, filter by each                                       | Kept, and the filters find it                                                                                                  |
| 8   | Sign in as Viewer, then Editor                                                                | Viewer: no upload or edit. Editor: no Delete. The API answers 403 for the same calls                                           |
| 9   | With a token of business A, `GET` a media ID of business B, under both business IDs           | 404 both times                                                                                                                 |
| 10  | Delete an item as Admin                                                                       | Gone from the library; a `media.cleanup` task is due in 30 days                                                                |
| 11  | Open an unsigned address of a `media-incoming` object                                         | Refused (the bucket is private)                                                                                                |
| 12  | Upload an MP4 of about 200 MB; in storage, note how long the private copy (`checked-…`) takes | Well under 30 seconds, the time limit of our storage client; the video becomes ready                                           |
| 13  | R2 settings of the `media-public` bucket, Object lifecycle rules                              | The default rule is there: unfinished multipart uploads are removed after 7 days                                               |

Record: date, environment, commit, who ran it, and the result of each step.

## 3. Known limits

- An action camera can record positions as a data track between the video samples (GPMF, CAMM). V1 has no
  `ffmpeg` (D22), so these are not removed. The metadata boxes phones write are.
- Videos are cleaned in pieces of 5 MB, one video at a time per worker process; a video is never held whole.
  They are checked and published from a private copy, so replacing the upload meanwhile changes nothing.
- An item whose worker crashed twice stays "processing" for up to a day; then `media.cleanup` (`stage: stuck`)
  marks it failed and removes its private files.
  Photos still are (up to 10 MB).
- There is no route to rename or delete a folder, and none to restore a deleted item.
