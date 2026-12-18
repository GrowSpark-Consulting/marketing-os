# Handoff: Week 2 Day 9 (Developer A), stopped early

Branch `day-9-brain-ai` (from `main` after PR #32). Stopped at a clean point on 18 Dec 2026 because
the session ran out of time. **No PR yet.** Two groups are committed and pushed; the tree is clean.

## Status

| Part                                                  | Status      | Where                  |
| ----------------------------------------------------- | ----------- | ---------------------- |
| G1 `packages/storage` (moved from day 12)             | **Done**    | commit `8ab60fc`       |
| G2 Safe website reader (`@marketing-os/core/fetch`)   | **Done**    | commit `a3e1c74`       |
| G3 Schema + `brain.draft` job + website scan pipeline | Not started | plan below             |
| G4 Write with AI + brochure flow (API + worker)       | Not started | plan below             |
| G5 Flaky `ai.test` job test                           | Not started | cause found, fix below |
| Final: merge `origin/main`, `pnpm check`, one PR, CI  | Not started |                        |

### G1 storage: done

- `createS3Storage` (AWS SDK v3 `~3.1192.0`), `createStorageFromEnv(logger)` (503 storage when
  `STORAGE_ENDPOINT` is empty), `pnpm storage:setup` (local buckets + public-read policy).
- Presigned PUTs sign `content-type` and `content-length`; checksums `WHEN_REQUIRED` (no checksum
  params in URLs); 15-minute links (max 1 h); signed private downloads with `Content-Disposition`.
- Every key built from / checked against the context's business; another business's key →
  `NotFoundError` before any storage call. Integration tests against MinIO (wrong size, wrong type,
  expired link, cross-business sign/read/copy/delete, public URL).
- ESLint: `@aws-sdk/*` / `@smithy/*` only in `packages/storage` (`eslint/storage-guard.js`).
- MinIO in `infra/docker-compose.yml` (host port 9100) and in CI (a `docker run` step + `storage:setup`);
  `STORAGE_*` in `.env.example`, CI and `infra/render.yaml`; `infra/r2-cors.json`; staging runbook
  section 10 (R2, pending Cloudflare account).
- Docs updated: D20 (day 9 implementation notes), D21, D22 (day 9 notes), `docs/api/week-2-contract-answers.md`
  (storage landed day 9).
- **Local set-up for whoever continues:** copy the new `STORAGE_*` lines from `.env.example` into `.env`,
  `pnpm infra:up`, `pnpm storage:setup`.

### G2 website reader: done

`packages/core/src/fetch/` (exported as `@marketing-os/core/fetch`; deps `undici ~8.14.1`,
`node-html-parser ~9.0.22`):

- `address-policy.ts`: only public unicast IPs (private, loopback, link-local, CGNAT, metadata
  169.254.169.254 / fd00:ec2::254 / 100.100.100.200, IPv4-embedding IPv6 forms, reserved ranges refused).
- `safe-fetch.ts`: http/https, ports 80/443 only, no URL credentials; checked lookup inside the
  connection (no DNS-rebinding window), IP literals checked directly; redirects by hand, max 3, each
  re-checked; 10 s per page; 2 MB also after decompression (gzip bomb → `too_large`).
- `robots.ts` (RFC 9309), `html.ts` (readable text + facts by pattern: social links, tel/mailto,
  WhatsApp, Meta Pixel, GA4, platform, theme colour, logo, fonts), `site-reader.ts` (`readWebsite`:
  max 10 pages, same site, home then about/services/prices/contact; failures map to
  `WEBSITE_SCAN_FAILURE_REASONS`).
- 74 tests: refusals (localhost, private ranges, 169.254.169.254, encoded IPs, ports, schemes),
  redirect into a private address, DNS rebinding, size/gzip/timeout limits, robots, page choice, facts.
- **Not yet done here:** saving text to `brain_sources` (needs G3's table). The reader returns pages;
  the scan job saves them.

## Test status at the stop

- `packages/storage`: typecheck, lint, 15 tests **pass** (needs MinIO running).
- `packages/core`: typecheck, lint, 215 tests **pass**.
- Full root `pnpm run lint` and `format:check` passed after G1; G2 files linted and formatted.
- The full `pnpm check` (all packages) was **not** run after G2. CI has not run (no PR).
- Known flaky (not yet fixed): `apps/worker/src/jobs/ai-test.integration.test.ts` (see G5).

## Decisions made today (approved by Nithisha)

1. **Object storage image:** MinIO's free images left Docker Hub (Sept 2026, project archived), so
   local and CI use **Chainguard's MinIO build** `cgr.dev/chainguard/minio` **pinned by digest**
   (`sha256:2ef0154c…fae5`, MinIO RELEASE.2026-12-14). It runs as root (its non-root user cannot
   initialise the data dir); local only, bound to 127.0.0.1. Written in D20.
2. **Schema (a-brain.prisma), as approved:** all with `business_id` first, `Cascade` from
   `businesses` (Brain content); children use composite FKs `(business_id, parent_id)` with `Cascade`:
   - `brain_website_scans`: url, state, failure_reason, job_id, confirmed_at/by.
   - `brain_brochures`: file name, content type, size, status, failure_reason, job_id,
     confirmed_at/by, created_by.
   - `brain_sources`: page or file text, url, hash; FK to a scan **or** a brochure (CHECK exactly one).
   - `brain_found_items`: group, target, label, value, confidence, source; FK to scan or brochure.
   - `brain_field_writes`: the Write-with-AI lock (field_key, job_id, active; partial unique index on
     active rows, in the migration SQL like `brain_drafts_one_pending_per_field`).
     Source text and found items are deleted with their scan/brochure; brochure DELETE also deletes the file.
3. **Scope:** the website scan **pipeline** today (reader → `brain_sources` → `brain.draft` → found
   items, tested end to end on fixture sites); the onboarding routes (`GET …/onboarding/scan`,
   confirm, retry, answer → scan) on **day 10**.
4. **Dependencies and AI models:** undici, node-html-parser (done); still to add: `unpdf` (pdf.js,
   eval off), `mammoth` + `jszip` (DOCX text, zip-bomb size check), in `apps/worker`. AI task rows
   (data migration): `brain.write` light, 1 credit, `gpt-6.2-sol`; `brain.scan` and `brain.extract`
   medium, 10 credits, `gpt-6.2-sol`.

## Next steps (exact)

**G3: schema + `brain.draft` + scan pipeline**

1. Add the five tables to `packages/db/prisma/schema/a-brain.prisma` (+ back-relations in
   `a-business.prisma`), `pnpm db:migrate --name day9_brain_sources`; add the partial unique index and
   the CHECK constraints by hand in that migration; plus a data migration inserting the three AI task
   rows into `ai_feature_tiers` / `ai_model_defaults` (`ON CONFLICT DO NOTHING`).
2. packages/ai: add `generateJson(task, { input, instructions, schema })` using the Responses API
   `text.format: { type: 'json_schema', strict: true }` (check the openai SDK 7.74 docs first); the
   fake provider returns deterministic JSON for tests.
3. Job `brain.draft` (packages/queue type, worker handler): payload IDs only
   (`{ businessId, correlationId, userId?, scanId | brochureId }`). Reads `brain_sources`, calls
   `brain.scan` / `brain.extract`, validates each value with `BRAIN_FIELD_VALUE_SCHEMAS` /
   item create schemas, **one retry on an invalid answer, then saves the valid part**. Pattern facts
   (links, phones → E.164 with the business country, emails, `website.*`) never come from the AI.
   Writes found items only, never accepted values; `selected` = high confidence and empty field.
   Prompt: page/file text is quoted untrusted data, extract facts only.
4. Website scan job: `readWebsite` → `brain_sources` rows → `brain.draft`; scan state and failure reasons.
5. Tests: drafts never overwrite accepted fields; partial save after two invalid answers; injected
   instructions in page text change nothing; isolation.

**G4: Write with AI + brochures**

1. Gateway action `brain.write_field` (`drafts.write`, not approval-class, `ai.admit` in `check`),
   route `POST …/brain/fields/{fieldKey}/write` (idempotent): unknown key 404, not `aiWritable` 400;
   lock row in the same transaction → 409 `ai_write_in_progress` + `jobId`; a lock whose job is
   finished or gone is taken over. Worker job writes the pending draft (supersedes the old one) and
   returns `{ fieldKey, draftId, value }` or `draft: null`; `routes/jobs.ts` shows `draft` for
   `brain.write`.
2. Brochure routes per `shared/brain-sources.ts` (create → SignedUpload, complete → `confirmUpload`
   - queue `brain.draft`, GET, found-items, confirm with 409 `already_confirmed`, DELETE). Worker:
     real type from magic bytes, `unpdf` / `mammoth`, `no_text`, `password_protected`, `wrong_type`.
     Clean-up of uploads not completed within an hour through `scheduleTask`.
3. Wire `createStorageFromEnv` into API `RouteDependencies` and worker dependencies (the vitest
   configs of api and worker need the same `module`-condition filter as `packages/storage/vitest.config.ts`).
4. Every new route: add to `BUSINESS_ROUTES` with `sampleBody` (isolation suite), plus success,
   invalid input, wrong role, other business's data tests.

**G5: flaky `ai.test` test, proper fix**

Cause: `findJob` (`packages/queue/src/queues.ts`) reads the job hash (`getJob` → `attemptsMade`,
`finishedOn`) **before** `getState()`. A job finishing between the two reads shows
`completed`/`failed` with the old attempt count (e.g. `attempts` 1 instead of 2, or 4 instead of 5).
Fix: read the state first (`queue.getJobState(jobId)`), then the job. Completed/failed are final and
BullMQ writes them in the same script as `attemptsMade`/`finishedOn`, so the snapshot is then
consistent. Add a unit test that pins the order (state read before the job hash).

**Finish:** update `docs/week-1-summary.md` open items / D17 notes, `git fetch && git merge origin/main`,
`pnpm check`, one PR with `gh`, wait for CI (the new "Start MinIO" step runs there for the first time).

## For Developer B (can be forwarded as is)

- `packages/storage` is implemented (landed day 9, not day 12). You can start the media library's
  server side now: `createUpload` into `media-incoming`, `confirmUpload`, `readHead` (real-type check),
  `copy` to `media`, `publicUrl`, `delete` / `deleteObject`. Details in D20 (day 9 notes) and D22.
- Local: copy the `STORAGE_*` lines from `.env.example` into your `.env`, `pnpm infra:up`, then
  `pnpm storage:setup` once. MinIO runs on `http://localhost:9100`; CORS allows `http://localhost:3000`.
- Uploads: `fetch(upload.url, { method: 'PUT', headers: upload.headers, body: file })`. Send exactly
  the given headers; the size is signed, so a different file size or type gets 403 from storage.
- Staging has no R2 yet (Cloudflare account pending): file routes answer 503 there until then.
- The Day 9 endpoints (Write with AI, brochures) are **not built yet**; keep the MSW mocks from the
  contracts (`shared/brain.ts`, `shared/brain-sources.ts`), which have not changed.
