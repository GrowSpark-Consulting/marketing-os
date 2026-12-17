# Contract request: shared R2 signing and key conventions (Week 2, day 12)

From: Developer B (web, media library) · To: Developer A (platform) · Status: **open**, 17 Dec 2026

Kickoff decision 0.8 (`docs/DEV-B-EXECUTION-PLAN.md` and `docs/DEV-A-EXECUTION-PLAN.md`): B owns the
media library end to end; **A owns only the shared R2 signing and key-prefix conventions**. The
Week 2 Backend Plan (day 12) sets: two buckets, `media-public` and `files-private`; object keys
always start with `businesses/{businessId}/` and are chosen by the server; R2 CORS lets only our
app's address upload.

On `main` (f4505fe) there is no R2 helper, no storage package, no R2 environment variables in
`.env.example` and no bucket set up. The brochure upload (day 9, `brain-ai-and-brochure.md` items
10–14), the contact import and export (`contacts-import-export.md`) and the media library all
wait for this. B's media proposal (`apps/web/docs/media-library-proposal.md`) is written against
the answers below as assumptions.

**Nothing below is a committed API shape.**

---

## The helper

1. **Where it lives.** A new `packages/storage` (A-owned), or inside an existing package? Which
   functions does B call? B needs at least: create a signed upload (PUT) link for a key, content
   type and maximum size; create a signed download (GET) link with a validity; read the first bytes
   of an object (real type check); read an object (for thumbnails); write an object (thumbnails);
   delete an object.
2. **Business scope.** Does the helper take the key suffix only and add
   `businesses/{businessId}/` from `getContext()` itself, so no module can build another business's
   key? B prefers that. How does it refuse a key outside the current business?
3. **Size limit.** A presigned PUT cannot enforce a maximum size by itself. Does the helper sign the
   `Content-Length` (fixed size declared up front) or use a presigned POST policy with
   `content-length-range`? The media upload sends the size in the request, so either works.
4. **Content type.** Is the declared `Content-Type` signed, so the browser must send exactly it?
   The real type is still checked from the first bytes after upload (plan, tests).
5. **Validity.** Default lifetimes for upload links and download links (export says 15 minutes)?
6. **Secrets.** R2 access keys are platform config (CLAUDE.md rule 6): environment only, read only
   inside the storage package, never logged. Which variable names go in `.env.example`?

## Keys

7. **Layout.** B proposes `businesses/{businessId}/media/{mediaId}/original.{ext}` and
   `…/media/{mediaId}/thumb-{width}.webp` in `media-public`; A's imports and exports would use
   `businesses/{businessId}/imports/…` and `…/exports/…` in `files-private`. Is there one agreed
   pattern (module folder, then a UUID v7), or does each module choose below the prefix?
8. **File names.** Keys never contain the user's file name (it is kept in the database). Agreed?

## Buckets, CORS, address

9. **Buckets per environment.** One pair per environment (local, staging, production), named how?
   For local development: a real R2 dev bucket, or a local S3-compatible service in
   `infra/docker-compose.yml`? B needs one to test uploads end to end.
10. **CORS.** Allowed origins (local web app, preview, staging, production), methods (`PUT`,
    `GET`), allowed headers (`Content-Type`), exposed headers (`ETag`). Who sets it, and where is it
    written down (`infra/`?).
11. **Public address (Week 2 plan decision "D10").** Images on customer sites and ads load from a
    custom domain such as `media.<platform-domain>` on the `media-public` bucket. The plan asks to
    confirm it on day 12 and set it up on staging, and to check whether that domain's DNS must sit on
    Cloudflare. Who owns this, and when? Note: the Week 2 plan's "D10" is this media address, but
    `docs/decisions/D10-row-level-security.md` is a different decision. The media address needs its
    own number in `docs/decisions/`.
12. **Public URLs in responses.** Does the API return a full URL (`https://media…/businesses/…`) or a
    key that the web app joins to a configured base address? B prefers a full URL from the server.

## Where B's server code goes

13. **Routes.** B's media routes (`/api/v1/businesses/{businessId}/media/…`): in `apps/api` under a
    B-owned folder (for example `apps/api/src/modules/media/`), registered in A's route registry? The
    CLAUDE.md ownership list gives `apps/api` to A, so the folder needs an explicit agreement.
14. **Worker job.** The `media.process` job (real type, dimensions, thumbnails) runs in
    `apps/worker`. Same question: B-owned folder there, defined with `jobType(...)` +
    `defineJob(...)` (D14)?
15. **Image library.** Thumbnails need an image library in the worker (`sharp` is the usual choice; it
    has an install script, so it needs `allowBuilds` with a reason in the pull request). Video
    thumbnails need `ffmpeg` or none for V1. A to agree, since the worker image is shared.

## Deletion

16. **Deleting objects.** When a media item is deleted, the object and its thumbnails are deleted
    too (plan). Immediately in the request, or by a job after the soft-delete undo window
    (CLAUDE.md rule 19)? B proposes: soft delete hides it at once; a job removes the objects after
    the undo window; "delete my data" removes them at once.
17. **Business deletion.** Does deleting a business remove everything under
    `businesses/{businessId}/` in both buckets? Whose job is it?
