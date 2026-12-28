# D22: Media library: Developer B's folders in Developer A's apps, and the rules that go with them

**Status:** Decided, 18 Dec 2026 (Week 2, day 8). Builds on the DEV-A/DEV-B plans section 0, item 8.

## Decision

1. **Developer B owns, end to end:** `apps/api/src/modules/media/`, `apps/worker/src/jobs/media/`,
   `packages/db/prisma/schema/b-media.prisma` (and its migrations), and
   `packages/contracts/src/modules/media/`. The rest of `apps/api` and `apps/worker` stays Developer A's.
2. **Registration:** B's folder exports its routes (in the route-registry format) and its job
   definitions (`jobType(...)` + `defineJob(...)`, D14). Developer A's registry imports them; that one
   line is reviewed by A. B's routes follow every API rule (permission map, Zod, isolation tests).
3. **Back-relations on `Business`:** Prisma needs them in A's `a-business.prisma`. Developer B adds
   the two lines (`mediaAssets`, `mediaFolders`) in her media pull request, and Developer A reviews
   them. This is the only edit B makes in an `a-*.prisma` file; the same rule applies to later B
   tables that reference `Business`.
4. **Storage:** the media module uses `packages/storage` only (D20). Uploads go to the private
   `media-incoming` area; the worker checks the real type, then copies the original and thumbnails to
   the public `media` area.
5. **Images:** `sharp` is allowed in the worker (it needs `allowBuilds` in `pnpm-workspace.yaml`, with
   the reason in the pull request). **No `ffmpeg` in V1:** videos get no thumbnail (placeholder).
6. **Permissions:** upload, edit and folders are `drafts.write`; delete is the new `media.delete`
   (Owner, Admin). Limits as Developer B proposed (images JPEG, PNG, WebP, GIF up to 10 MB; MP4 up to
   200 MB; alt text 300; 20 tags of 40 characters; one folder level, names 60 characters).

## Day 9 note (18 Dec 2026)

`packages/storage` is implemented (D20, landed day 9 instead of day 12), so Developer B can start the
media library's server side now: `createUpload` into `media-incoming`, `confirmUpload`, `readHead`
for the real-type check, `copy` to `media`, `publicUrl`, `delete` / `deleteObject`. The API and
worker get the instance from `createStorageFromEnv(logger)` (one shared instance, passed in through
the route and worker dependencies). Local set-up: `pnpm infra:up`, then `pnpm storage:setup`.

## Day 18 note (28 Dec 2026, takes effect with Developer A's review)

Developer B also owns `packages/media`: what the media library tells other modules about its items.
Ads asks `getMediaForAds(ctx, mediaIds)` instead of reading `media_assets` itself. It is read-only, in the
current business, and leaves out unknown, deleted and other businesses' items. Its `storageKey` stays on
the server (D20). Which images Facebook accepts is still decided in Ads (D28).
