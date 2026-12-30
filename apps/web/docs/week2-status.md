# Week 2 status (Developer B, web)

Branch `dev-b/week2-brain-onboarding`, from `main` at 5c734ee. Living document: one section per
day, updated at each stop.

## 1. Week 1 verification (17 Dec 2026)

Checked against the repository, not against earlier progress reports.

**Gates run on `main` (5c734ee), `apps/web`:** `pnpm test`: 22 files, 175 tests pass.
`pnpm typecheck`: clean. `pnpm lint`: clean. CI (`.github/workflows/ci.yml`) runs lint, format
check, type-check, tests and build for the whole workspace, so `apps/web` is covered.

| Day | Deliverable (DEV-B plan, Week 1)                                   | State                 | Evidence                                                                                                                                                                                                                    |
| --- | ------------------------------------------------------------------ | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Next.js app, design tokens, base components                        | Done                  | `src/components/ui/*`, `/design`                                                                                                                                                                                            |
| 1   | Vercel preview                                                     | **Not done**          | No Vercel project (week-1-summary open items: "Vercel Pro account", owner B)                                                                                                                                                |
| 2   | Shell under `/b/{businessId}`, sidebar, sign-in/up, MSW setup      | Done                  | `src/components/shell/*`, `src/config/navigation.ts`, `src/app/sign-in`, `src/mocks/*`                                                                                                                                      |
| 3   | API client (bearer, request ID, errors, idempotency), team screens | Done                  | `src/lib/api/*` (+ tests), `src/app/b/[businessId]/settings/*`, `src/mocks/accounts.test.ts`                                                                                                                                |
| 4   | AI usage card, heavy-task notice, allowance banners                | Done, wired (PR #18)  | `src/components/ai/*` tests; `endpoints.ts` `getAiUsage`, `estimateAi`; `ai` MSW group                                                                                                                                      |
| 5   | Job progress hook, AI working/paused, Write with AI, AI draft      | Done, wired (PR #18)  | `src/lib/api/jobs.ts` + test, `use-ai-task.tsx` + test, `write-with-ai-button`, `ai-draft-badge` + tests                                                                                                                    |
| 6   | Approvals inbox, notifications, activity                           | **Presentation only** | Components + tests exist; not routed, not in nav, no endpoints/mocks. A's Day 6 backend is WIP on `origin/day-6-gateway` (not merged), no shared contract. Request: `contract-requests/approvals-notifications-activity.md` |
| 7   | Staging integration, Playwright smoke tests                        | **Blocked**           | No Playwright config or dependency in the repo; no staging URLs, Clerk staging keys, test users or OpenAPI. `day7-staging-blockers.md`                                                                                      |
| 7   | Neutral no-access page                                             | Done                  | `NoAccess` in `src/components/business/business-frame.tsx`                                                                                                                                                                  |
| —   | Media-library design (Week 1 deliverable)                          | **Not found**         | No media design document in the repo. Carry to Day 12.                                                                                                                                                                      |

Week 1 exit gate: "screens type-check against contracts" passes; "no-access page" passes;
"staging smoke test passes" **does not** (blocked as above). The Day 6 and Day 7 blockers stay
open and are tracked in `day7-staging-blockers.md`.

## 2. Week 2 dependency report

What each day needs from Developer A, and what exists on `main` today.

| Day | B builds                                                     | Needs from A                                                                                                | On `main` now                                    | Plan                                                                                                                                          |
| --- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 8   | Brain editor, draft badges Accept/Reject                     | Brain contracts (A day 8); permission for accept/reject                                                     | **None** (no schema, table or route)             | Presentation components + `/design` demo; `contract-requests/brain.md`                                                                        |
| 9   | Write with AI on Brain fields; brochure upload; confirm card | `POST .../brain/fields/{field}/write`, scan/confirm-card contracts, brochure signed-upload helper (A day 9) | AI job polling exists (`jobs.ts`, `use-ai-task`) | Reuse `WriteWithAiButton` + `useAiTask`; request scan/confirm and upload contracts                                                            |
| 10  | Chat onboarding, empty dashboard                             | Onboarding questions as data, `/onboarding` state APIs, dashboard summary (A day 10)                        | None                                             | Request contract; presentation first                                                                                                          |
| 11  | Contacts list/detail/timeline/consent/dupes                  | Contacts contracts (A day 11)                                                                               | None                                             | Request contract; presentation first                                                                                                          |
| 12  | Import wizard; **media library full stack**                  | Import/export contracts; **R2 signing and key-prefix conventions** (A day 12)                               | No R2 helper, no `b-*.prisma` file yet           | Media is B's own contract (`packages/contracts/src/modules/media/`) and `b-media.prisma`; needs A's R2 conventions before the upload endpoint |
| 13  | Facebook connected-account screens                           | Meta connector, OAuth callback, asset listing contracts (A day 13)                                          | `CONNECTED_ACCOUNT_CHANGE` route rule exists     | Request contract; screens on mocks                                                                                                            |
| 14  | Staging E2E, a11y/responsive pass                            | Staging URLs, Clerk staging, test users, Playwright decision                                                | Blocked (Week 1 Day 7)                           | Carries the Week 1 Day 7 blocker                                                                                                              |

Cross-cutting risks:

- A is still finishing Week 1 Day 6 (`origin/day-6-gateway`, WIP) and Day 7 (staging, OpenAPI).
  Week 2 Backend Plan says "unfinished Week 1 items are done first", so A's Brain contract
  (day 8) is likely later than B's day 8. Every Week 2 screen except the media library depends on
  an A contract.
- Day 12 is the only day where B owns the contract, the tables and the API. It is the best place to
  absorb slack if A's contracts are late.

## 3. Day 8 plan

Goal (Frontend Plan, day 8): Brain editor with sections, services, offers, audiences; "AI draft"
badges with Accept and Reject; AI drafts are visibly unaccepted until confirmed (Week 2 exit gate).

Because the Brain contract is not merged, Day 8 follows the Week 1 Day 6 precedent:
presentation components driven by callbacks and a UI view model, no invented API shape.

1. `contract-requests/brain.md` (done) and this report.
2. View model and pure helpers (`components/brain/brain-model.ts`): field and item status,
   draft counts, missing required fields; `formatMoney` in `lib/format.ts` (minor units + ISO
   currency, rule 16).
3. `BrainFieldRow`: accepted value, hand edit, pending AI draft shown **next to** the accepted value
   with Accept/Reject (reuses `AiDraftBadge`); read-only without `drafts.write`.
4. `BrainSectionCard`: one section (profile, tone, goals, brand kit, ...).
5. `BrainItemList`: services, offers, audiences; add, edit, delete, accept/reject a drafted item.
6. `BrainEditor`: section navigation, completeness summary, "Accept all" / "Reject all" drafts.
7. `/design` demo with sample data; tests for every component and helper.

Not on Day 8 (blocked on the contract): `endpoints.ts` functions, the `brain` MSW group, the
`/b/{businessId}/brain` route and the sidebar path.

### Files expected to change

New: `apps/web/docs/contract-requests/brain.md`, `apps/web/docs/week2-status.md`,
`apps/web/src/components/brain/{index.ts, brain-model.ts, brain-model.test.ts,
brain-field-row.tsx, brain-field-row.test.tsx, brain-section-card.tsx, brain-item-list.tsx,
brain-item-list.test.tsx, brain-editor.tsx, brain-editor.test.tsx}`,
`apps/web/src/components/ui/text-area-field.tsx`, `apps/web/src/app/design/brain-day8-demo.tsx`.

Changed: `apps/web/src/lib/format.ts` (+ test), `apps/web/src/components/ui/index.ts`,
`apps/web/src/app/design/page.tsx`, `apps/web/src/app/design/sample-data.ts`.
(Actual: `sample-data.ts` was not needed; `use-pending-action.ts`, `ui/field.tsx` and
`ai/ai-draft-badge.tsx` (+ test) were also changed. See the Day 8 handoff.)

Not touched: anything outside `apps/web` (no shared contracts, schema, API or worker).

## 4. Day 8 handoff (17 Dec 2026)

**Status: Review.** Presentation layer done and tested. Not wired to an API because A's Brain
contract does not exist yet.

### Done

| Piece                                                                                                                                                                                  | Files (`apps/web/src/`)                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Brain view model: fields with accepted value + separate AI draft; items draft/accepted; draft targets; missing required fields; item validation                                        | `components/brain/brain-model.ts` (+ test)                             |
| Field row: accepted value, hand edit (text, long text, URL, list one-per-line), AI draft beside the accepted value with Accept/Reject, read-only scanned fields, read-only for Viewer  | `components/brain/brain-field-row.tsx` (+ test)                        |
| Services, offers, audiences: list, add/edit dialog with validation, delete confirmation, accept/reject drafted items, empty state                                                      | `components/brain/brain-item-list.tsx` (+ test)                        |
| Editor: section navigation with per-section draft counts, completeness summary, "N AI drafts waiting", Accept all, Reject all (confirmation), read-only notice                         | `components/brain/brain-editor.tsx`, `brain-section-card.tsx` (+ test) |
| Double-click safe actions (ref guard) with inline errors through `describeError`; one AI-draft decision at a time across the editor (field, item, Accept all, Reject all share a lock) | `components/brain/use-pending-action.ts`                               |
| Money: `formatMoney`, `parseMoneyInput`, `moneyToInputText`: integer minor units, no floats (rule 16)                                                                                  | `lib/format.ts` (+ test)                                               |
| `TextAreaField`; `controlClassName(…, { multiline })`                                                                                                                                  | `components/ui/text-area-field.tsx`, `field.tsx`                       |
| `AiDraftBadge` `readOnly` (draft visible, no buttons)                                                                                                                                  | `components/ai/ai-draft-badge.tsx` (+ test)                            |
| `/design` demo with an Editor/Viewer switch, sample data in local state                                                                                                                | `app/design/brain-day8-demo.tsx`, `page.tsx`                           |

### Evidence

- `pnpm test` (apps/web): **26 files, 226 tests pass** (was 22 / 175 on `main`). New: 9 model, 12
  field row, 9 item list, 14 editor, 7 format, 1 draft badge.
- `pnpm typecheck`, `pnpm lint`, `prettier --check`: clean. `pnpm build`: passes, `/design`
  prerendered.
- **Visual check not done.** `next dev` on this machine fails on every page with a Turbopack panic
  (the CSS loader cannot start a Node child process, Windows exit code `0xc0000142`). The
  production build is not affected. Desktop/tablet/mobile review of `/design` is still open.

### Not done on Day 8 (blocked on A's Brain contract)

- `endpoints.ts` Brain functions, `brain` MSW group, contract → view-model adapter,
  `/b/{businessId}/brain` route, "Business Brain" sidebar path.
- Staging evidence (Week 1 Day 7 blocker still open).

### Decisions taken (to confirm)

- A field with only a draft counts as **missing** (modules use accepted values only). Contract
  request item 18.
- Accept/Reject are shown to `drafts.write` (Owner, Admin, Editor). Contract request item 19 asks A
  whether it should be `approvals.decide` instead.
- Reject all asks for confirmation; Accept all does not (nothing is lost, and each value stays
  editable).

### Blockers

1. Brain contract (A, Week 2 day 8): `contract-requests/brain.md`, 20 questions.
2. Week 1 Day 6 (A's `day-6-gateway` branch, WIP) and Day 7 (staging, Playwright, OpenAPI): open.
3. Local `next dev` Turbopack panic (environment).

### Next steps

1. Review this branch; visual check of `/design` at 1440, 768 and 375 px on a machine where
   `next dev` runs.
2. When A merges the Brain contract: endpoints, MSW group, adapter (+ tests), route, nav path.
3. Day 9: Write with AI per Brain field (reuse `WriteWithAiButton` + `useAiTask`), brochure upload,
   confirm card. Needs the day 9 contracts; send a contract request first.

## 5. Day 9 handoff (17 Dec 2026)

Branch `dev-b/day9-brain-ai-brochure` from `main` at 8814196 (PR #20 merged).

**Status: Review.** UI done and tested. Nothing is connected to an API: there is still no Brain,
Brain-write, upload, R2, scan or extraction contract on `main`
(`contract-requests/brain-ai-and-brochure.md`, 23 questions; `brain.md` still open).

### Done

| Piece                                                                                                                                                                                                                                                                                                                                                                 | Files (`apps/web/src/`)                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Write with AI on text, long-text and list fields (not URL or read-only): optional instruction, `AiWorkingState` while writing, failure with Try again (same instruction), "nothing to write" result; the draft appears beside the accepted value through `AiDraftBadge`; hidden while hand-editing; shares the draft-decision lock with Accept, Reject and Accept all | `components/brain/brain-field-row.tsx`, `brain-section-card.tsx`, `brain-editor.tsx`, `brain-model.ts` (`supportsWriteWithAi`) |
| Brochure upload: formats and size limit as props, client check before upload, file name, size, real progress only, cancel (AbortSignal), failure and retry of the same file, one upload at a time; the parent owns signing and the direct R2 upload                                                                                                                   | `components/brain/brochure-upload.tsx`, `lib/format.ts` (`formatFileSize`)                                                     |
| Confirm card: grouped found items, tick and inline edit per item, "Please check" on unsure items (unticked by default), editing ticks an item, empty ticked values refused, Save sends only ticked items, runs once and locks after success, retry after failure, read-only for Viewers, empty state                                                                  | `components/brain/found-items-card.tsx`                                                                                        |
| `/design` demo, labelled sample data, simulated in the page: Write with AI, failure switches, upload progress, "Reading your brochure…", confirm card                                                                                                                                                                                                                 | `app/design/brain-day9-demo.tsx`, `page.tsx`                                                                                   |

### Blocked on Dev A (contract-requests/brain-ai-and-brochure.md)

- Brain write route, job result and empty-result semantics (items 1–8): the `onWriteFieldWithAi`
  callback is ready for `useAiTask` + `pollJob`.
- R2 signing, accepted formats and size, completion and extraction job (items 9–14): `onUpload` is
  ready for the signed upload.
- Found-items shape, groups, default tick, confirm body and idempotency (items 15–23): the confirm
  card needs one adapter.
- No endpoint, MSW group or route was added.

### Decisions taken (to confirm)

- Write with AI is not offered on URL or read-only (scanned) fields (item 7).
- "Please check" items start unticked (item 18, product decision for Raja).
- One AI write at a time in the editor: it holds the draft-decision lock while the job runs.

## 6. Day 10 handoff (17 Dec 2026)

Branch `dev-b/day10-chat-onboarding` from `main` at cbcebdf (PR #22 merged).

**Status: Review.** UI done and tested. Nothing is connected to an API: there is no onboarding,
question-list, scan-state or dashboard-summary contract on `main`
(`contract-requests/onboarding-and-dashboard.md`, 27 questions). The day 8 and day 9 requests are
still open.

### Done

| Piece                                                                                                                                                                                                                                                                                                                                                                                                                       | Files (`apps/web/src/`)                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Chat onboarding: one question at a time as chat bubbles, earlier answers stay visible with Edit, server-driven current question and progress bar, plain / URL / choice (one or several chips) / describing (suggestion cards to tap or edit, plus typing) inputs, Skip on optional questions only, AI follow-up bubble, saving state, failure with the answer kept, focus moves to each new question, read-only for Viewers | `components/onboarding/onboarding-chat.tsx`, `onboarding-model.ts` (validation, URL normalising) |
| Website scan status in the chat: "Reading your website…" for `queued`, `running`, `retrying` (shared job states), finished, and a plain-words failure that lets the chat carry on; Try again only when the parent allows it; no percentage, no time estimate, no cost notice                                                                                                                                                | `components/onboarding/website-scan-status.tsx`                                                  |
| Confirm card reused from day 9, extended: a found value for a field that already has an accepted value shows "Already in your Brain" with the current value and starts unticked                                                                                                                                                                                                                                             | `components/brain/found-items-card.tsx` (`FoundItem.accepted`)                                   |
| Summary card: every answer, skipped ones marked, Edit / Answer per row, Finish disabled until required questions are answered, runs once and locks, retry after failure, read-only for Viewers; optional "Connect your accounts" step (Facebook "Coming soon" until day 13)                                                                                                                                                 | `components/onboarding/onboarding-summary-card.tsx`, `onboarding-connect-step.tsx`               |
| Empty dashboard: welcome, next-steps checklist (count from the server's items, loading, error with retry, all-done state, links hidden for Viewers), "Nothing to report yet" (no metrics, not even zeros), module links or "Coming soon"                                                                                                                                                                                    | `components/onboarding/new-business-dashboard.tsx`, `next-steps-checklist.tsx`                   |
| `/design` demo: sample questions in the D9 order, simulated saves, suggestions (AI or starter pack), follow-up, scan → confirm card, summary, connect step, dashboard; Owner / Editor / Viewer, "Saves fail", "Scan fails", "AI unavailable"; every scan state side by side                                                                                                                                                 | `app/design/onboarding-day10-demo.tsx`, `page.tsx`                                               |

### Blocked on Dev A or Raja (contract-requests/onboarding-and-dashboard.md)

- Question list, wording, chips and whether D9 is decided (items 1–3, Raja).
- Onboarding state, answer / skip / back / finish, follow-up, idempotency and role (items 4–15).
- Suggestions route and timing (items 16–18), scan start / state / retry (items 19–24).
- Dashboard summary and next-step items (items 25–27).
- No endpoint, MSW group or route was added; the business home is unchanged.

### Decisions taken (to confirm)

- Owner, Admin and Editor can answer; Viewers see the chat read-only (item 15).
- A found value for a field with an accepted value starts unticked (item 24, day 9 item 21).
- The empty dashboard draws no metric tiles (item 26).

### Seen in the browser (production build, `/design`)

Desktop (1366 px), tablet (768 px) and mobile (375 px, in an iframe because the browser window
could not be resized): no horizontal overflow in the Day 10 demo; no console errors. Two issues
found and fixed (doubled "try again" in the save error; follow-up bubble now after its question).
Fixed after review: the confirm card appearing mid-chat no longer pushes the current question down.
`useKeepInPlace` (`components/onboarding/use-keep-in-place.ts`) keeps the input where it is on
screen while content above it grows or shrinks (only while the input is on screen; the browser's own
scroll anchoring is turned off for the chat so it does not correct twice), and the chat's new
`notice` slot shows "We finished reading … · Review what we found" right above the input, which
scrolls to and focuses the card. Measured on the production build: the input stayed at the same
position through the scan (before: pushed down by about 975 px). Still open: the Day 8 Brain editor
demo overflows at 375 px (its card header actions), unrelated to Day 10.

## 7. Day 11 handoff (17 Dec 2026)

Branch `dev-b/day11-contacts` from `main` at cbcebdf (PR #22 merged).

**Status: Review.** Contacts UI done and tested. Nothing is connected to an API: there is no
contacts contract, schema or route on `main` yet (A's Week 2 day 11).
Request: `contract-requests/contacts.md`, 25 questions.

Built in parallel with Day 10 (PR #23); `main` merged in after #23 landed.

### Done

| Piece                                                                                                                                                                                                           | Files (`apps/web/src/`)                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| View model and checks: lead status (Customer needs a value in minor units), consent per channel (latest record), custom field values and definitions (D13, max 50), contact input, filters, date range          | `components/contacts/contact-model.ts` (+ test)                                                                                                                                                     |
| Contact list: search on submit (name, phone, email), filters (lead status, source, tag, city, created from/to), table, possible-duplicate badge, Load more, empty / no-match / error / loading states           | `components/contacts/contact-list.tsx` (+ test)                                                                                                                                                     |
| Contact page: details, edit dialog with server field errors, soft delete with confirmation, lead status control, tags, custom fields, consent (display only), timeline, duplicate banner, read-only for Viewers | `components/contacts/contact-detail.tsx`, `lead-status-control.tsx`, `contact-tags.tsx`, `custom-field-values.tsx`, `consent-panel.tsx`, `contact-timeline.tsx`, `contact-form-dialog.tsx` (+ test) |
| Duplicate review: pairs side by side, what matched, "Not a duplicate" (one at a time, double-click safe), no merge                                                                                              | `components/contacts/duplicate-review.tsx` (+ test)                                                                                                                                                 |
| Custom field settings: list, add (text, number, date, single choice with choices), delete, limit of 50                                                                                                          | `components/contacts/custom-field-settings.tsx` (+ test)                                                                                                                                            |
| `formatDateTime` (business timezone)                                                                                                                                                                            | `lib/format.ts` (+ test)                                                                                                                                                                            |
| `/design` demo with sample data: list with working filters, contact page (Editor and Viewer), duplicates, custom fields, loading and empty                                                                      | `app/design/contacts-day11-demo.tsx`, `page.tsx`                                                                                                                                                    |

### Evidence

- `pnpm test` (apps/web): **36 files, 307 tests pass** (was 31 / 263 on `main`).
- `pnpm typecheck`, `pnpm lint` (repo), `prettier --check` (repo): clean. `pnpm build`: passes.
- **Visual check not done**: no browser could reach the local dev server from the build machine.

### Not done on Day 11 (blocked on A's contacts contract)

- `endpoints.ts` contact functions, `contacts` MSW group, contract → view-model adapter,
  `/b/{businessId}/contacts`, `/contacts/{id}`, `/contacts/duplicates` routes, the
  "Contacts & Leads" sidebar path, and custom fields under Settings.
- Recording consent by hand (contract item 22): the consent card is display only.

### Decisions taken (to confirm)

- Lead status, tags and custom field values are offered to `drafts.write`; delete to Admin and
  above; custom field settings to `business.settings` (items 14, 17, 19).
- "Not a duplicate" is offered to `drafts.write` (item 24).
- The list searches on submit, not on each key.

## 8. Day 12 handoff (17 Dec 2026)

Branch `dev-b/day12-import-export-media` from `main` f4505fe. Scope agreed for today: **screens and
the media proposal only; no code under `packages/` or `apps/api`.**

### Contract availability on `main`

- Contact import and export (A): **missing**. No import/export contract, route, R2 helper or bucket.
  Questions: `docs/contract-requests/contacts-import-export.md`.
- Shared R2 signing and key prefix (A, decision 0.8): **missing**. Questions:
  `docs/contract-requests/r2-storage-conventions.md`.
- Media library (B): contract and tables **proposed** in `docs/media-library-proposal.md`, for A's
  review. Not built: it needs the R2 helper, an agreed place for B's routes and worker job, an image
  library in the worker, and the media address decision (the Week 2 plan's "D10", which clashes with
  `docs/decisions/D10-row-level-security.md`).

### Built (callback-driven, sample data only in `/design`)

| Piece                                                                                                                                                                        | Files (`apps/web/src/`)                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Import model: server-suggested mapping, field chosen twice, no phone or email column, missing consent answers                                                                | `components/contacts/import-model.ts` (+ test)                            |
| Import wizard: upload with byte progress, "Reading {file}…", column mapping with sample rows, consent basis per channel (nothing preselected), summary, progress, report     | `components/contacts/import-wizard.tsx` (+ test)                          |
| Export dialog: contacts or leads, current filters, preparing, signed link with its expiry time, expired link, Admin and above only                                           | `components/contacts/contact-export.tsx` (+ test)                         |
| Media model: type and size check per format, tag parsing, edit checks                                                                                                        | `components/media/media-model.ts` (+ test)                                |
| Media upload queue: several files, one at a time, progress per file, cancel, retry, refused files with the reason                                                            | `components/media/media-upload.tsx` (+ test)                              |
| Media library: folder, tag and type filters, grid with thumbnails, preparing and failed items, details dialog (alt text, tags, folder, delete with confirmation), new folder | `components/media/media-library.tsx`, `media-details-dialog.tsx` (+ test) |
| Brochure upload: optional title and picker label, reused for the contacts file                                                                                               | `components/brain/brochure-upload.tsx`                                    |
| `/design` demo: role switch, simulated failures, import, export and media flows                                                                                              | `app/design/import-media-day12-demo.tsx`, `page.tsx`                      |

No progress percentage or time estimate is shown for any server job; upload progress is the
browser's own byte count.

### Evidence

- `pnpm test` (apps/web): **48 files, 408 tests pass** (was 42 / 363 on `main`).
- `pnpm typecheck`, `pnpm format:check`: clean. Repo lint: clean, apart from the git-ignored local
  folder `Marketing_OS_V32_plugin/` on the build machine, which CI never sees. `pnpm build`: passes.
- Browser check of `/design` (production build, Chrome): import from file to report (sample errors
  included), export to an expiring link, upload queue with a refused file, preparing → ready, save
  and delete in the details dialog, and the Owner/Admin/Editor/Viewer controls. Nothing in the
  card overflows at 768 or 375 px wide. No console errors. Two fixes came out of it: the consent
  step showed its error before the user had tried to continue, and the limits line repeated "JPEG"
  (`.jpg` and `.jpeg`). Both now have tests.

### Not done on Day 12

- Endpoint functions, MSW handlers, adapters and the `/b/{businessId}/media` and contacts import
  routes (blocked on the contracts above).
- Media API, tables, worker job and R2 setup (blocked on A's R2 conventions and review).

### Decisions taken (to confirm)

- Import is offered to `drafts.write`; export to Admin and above (plan).
- Media delete is offered to Admin and above (proposal, section 7).
- Media limits: alt text 300, 20 tags of 40 characters, folder names 60 (proposal, section 2).

## 9. Day 13 handoff (17 Dec 2026)

Branch `dev-b/day13-meta-connect` from `main` 9752a3e (Day 12 merged as #28). Frontend only.

### Contracts

- **Existing, used:** `business.owner` (connected accounts, D2); the 403 `reauth_required`
  reason and `useReverifiedAction` (Clerk re-verification, then one retry); the vault's token
  statuses (`active`, `expiring`, `needs_reconnect`, `revoked`) as the model for the UI statuses.
- **Missing (Developer A):** every Meta contract and route: connection status, start, complete
  (callback), disconnect, the asset list, the asset selection, Meta error reasons and limits. No
  `packages/connectors`, no `connected_assets` table. No Meta decision recorded; the Week 2 plan's
  "D11" and "D12" (Graph API version, token type) clash with the recorded D11 and D12. Questions:
  `docs/contract-requests/meta-connect-and-assets.md`.

### Built (callback-driven, sample data only in `/design`)

| Piece                                                                                                                                                                                                                         | Files (`apps/web/src/`)                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| View model: statuses, plain permission labels (V1 plan 3.1), asset filter, one-or-many selection with a "none" choice, change list, summary, reading Facebook's redirect                                                      | `components/meta/meta-model.ts` (+ test)             |
| Connection card: not connected, connected with details, ends soon, needs reconnect (missing permissions or not accepted), disconnected; connect / reconnect with failure and retry; re-login cancelled; disconnect dialog     | `components/meta/meta-connection-card.tsx` (+ test)  |
| Callback screen: sends only the code and state, once (StrictMode-safe); "connected" only after the API confirms; cancelled, refused and incomplete links; start again                                                         | `components/meta/meta-callback.tsx` (+ test)         |
| Asset picker: loading, load error, refused (403), nothing shared, kinds Facebook did not share, search, kind filter, select and deselect, unavailable assets, summary, undo, review dialog, save failure and retry, read-only | `components/meta/meta-asset-picker.tsx` (+ test)     |
| `/design` demo: roles, six connection states, simulated Facebook return, failure switches                                                                                                                                     | `app/design/meta-connect-day13-demo.tsx`, `page.tsx` |

### Integration status

- **API:** none. No endpoint functions in `lib/api/endpoints.ts`: no contract to type them with.
- **MSW:** none, for the same reason (no speculative handlers).
- **Routes:** no `/b/{businessId}/settings/connected-accounts` page, no callback route and no
  sidebar path yet: the callback path itself is an open question (contract request item 8).

### Security

- The UI has no token anywhere. The code and state pass through the callback screen once and are
  never stored, logged or shown; tests check they never appear in the page.
- The callback never exchanges the code; it hands the code and state to the parent once. Facebook's
  `error_description` from the link is not shown (anyone can write it).
- Owner-only controls are hidden for other roles; the API must still check the role and the
  recent sign-in (`CONNECTED_ACCOUNT_CHANGE`).
- The demo uses no Facebook address, API call or token; its sample values are labelled.

### Evidence

- `pnpm test` (apps/web): **52 files, 446 tests pass** (main: 48 / 408).
- `pnpm typecheck`, `pnpm lint`, `prettier --check .`: clean. `pnpm build`: passes.
- Browser check of `/design` (production build, Chrome, 1366, 768 and 375 px): connect →
  simulated return → "connected" only after the simulated API; cancel, start failure, callback
  failure, re-login cancelled; missing permissions; disconnect; picker search, filter, selection,
  save failure and retry, "Saved."; Owner, Admin, Editor, Viewer. Keyboard: Tab to the choices,
  arrow keys between radios (the disabled account is skipped), Space to tick, Enter opens the
  review dialog, focus moves in, Escape closes it and focus returns. No overflow at any width, no
  console errors.
- Fixed during the check (each with a test where it is behaviour): "Saved." never showed after a
  save; a chosen ad account could not be cleared from the keyboard (now a "No ad account" choice);
  the status badge squeezed the card text on a phone; the demo's sample label overflowed at 375 px.

### Developer A dependencies for Day 14

- The Meta contract (items 1–24 of the request), the redirect path and the Meta app settings.
- Recorded decisions for the Graph API version and token type, with their own numbers.
- Raja: permission wording, privacy policy, terms and data-deletion text (items 25–26).

## 7. Brain integration (18 Dec 2026, after #31 contracts and #32 Day 8 Brain)

Branch `dev-b/week2-brain-integration`, rebased on `main` at 0fdcfca (#32).

### Wired to the live Day 8 routes (`docs/api/openapi.json`, tag "Business Brain")

| Piece                                                                                                                                                     | Files (`apps/web/src/`)                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Endpoints: Brain, PATCH fields, completeness, drafts accept/reject (Idempotency-Key), services/offers/audiences list, add, edit, delete, restore          | `lib/api/endpoints-brain.ts`                                                   |
| Contract → view model: every BRAIN_FIELDS type (choice, multi-choice, opening hours, colours, phone, email, ...), client checks with the contract schemas | `components/brain/brain-adapter.ts`, `brain-field-input.tsx`, `brain-model.ts` |
| Page `/b/{businessId}/brain` and the "Business Brain" sidebar path                                                                                        | `app/b/[businessId]/brain/`, `config/navigation.ts`                            |
| Drafts are always decided by explicit ID; `draft_superseded` reloads the Brain                                                                            | `app/b/[businessId]/brain/brain-page.tsx`                                      |
| Error messages: issue reason codes (`field_read_only`), `limit_reached` with `details.limit`, `restore_window_passed`                                     | `lib/api/errors.ts` (+ test)                                                   |
| `brain` MSW group mirroring the routes, isolation (404), Viewer refusal (403), limits and the 30-day restore                                              | `mocks/brain.ts`, `brain-state.ts` (+ `brain.test.ts`)                         |

Changes are hidden from Viewers (`drafts.write`, the same permission as the 15 changing routes);
the API refuses them anyway (403).

### Built against the contract, live with Day 9

Write with AI (`POST .../brain/fields/{fieldKey}/write`, job with optional `draft`) and the brochure
(signed upload, `brain.extract` job, found items, confirm) are typed from the merged contracts and
run on the mocks. They call routes that arrive in Developer A's Day 9 PR, together with
`packages/storage`. Until then they answer 404 against the real API.

### Evidence

- apps/web: `pnpm typecheck`, `pnpm lint`, prettier: clean; `pnpm vitest run`: **56 files, 493
  tests pass**; `pnpm build` passes (route `/b/[businessId]/brain`).
- Root `pnpm check`: lint, format check and typecheck pass; `packages/db` integration tests need
  PostgreSQL (Docker was not available on this machine), unchanged by this branch.
- Not verified against staging: the Render API is not live yet.

### Open with Developer A / Raja

- Onboarding wording, chips and budgets (D18) stay draft until Raja confirms. The consent wording (D19) was
  approved on 30 Dec 2026.
- Day 9: Write with AI and brochure routes; storage for signed uploads.

## 8. Onboarding and dashboard integration (18 Dec 2026)

Branch `dev-b/week2-onboarding-dashboard`, from `main` at 878c535 (#33 merged).

**Status: built against the merged contracts (#31) and mocks.** Developer A's onboarding,
scan and dashboard routes are not on `main` yet (Week 2 days 9–10), so the screens run on the
`onboarding` and `dashboard` mock groups until they are.

### Built

| Piece                                                                                                                                                                                                          | Files (`apps/web/src/`)                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Endpoints: state, answer, skip, back, suggestions, finish, scan, scan confirm, scan retry, dashboard summary (Idempotency-Key on every change)                                                                 | `lib/api/endpoints-onboarding.ts`                                                              |
| Contract → chat view model: questions from `ONBOARDING_QUESTIONS` in the server's order (unknown question → "reload"), answers and skips, answer sources, follow-up, 409 `required_missing` text               | `components/onboarding/onboarding-adapter.ts` (+ test)                                         |
| `/b/{businessId}/onboarding`: the chat, suggestions, website scan status and confirm card under the website answer, summary card, finish → connect step → dashboard; Viewers read-only                         | `app/b/[businessId]/onboarding/` (+ test)                                                      |
| Business home: dashboard summary; Owners, Admins and Editors are sent to the chat while onboarding is in progress, Viewers see the dashboard; metrics only when `hasActivity`                                  | `app/b/[businessId]/business-home.tsx` (+ test), `components/onboarding/dashboard-metrics.tsx` |
| Next steps link only when the member has the step's `permission` and the screen exists (Connected Accounts and Meta campaigns are not built yet; contacts import links to `/contacts/import` since section 10) | `toNextSteps` in `onboarding-adapter.ts`                                                       |
| `onboarding` and `dashboard` MSW groups: answers saved into the Brain, one follow-up, Instagram only without a website, scan with `brain.scan` job, three scans at most, finish rules, 404 and 403             | `mocks/onboarding.ts`, `mocks/dashboard.ts` (+ `onboarding.test.ts`)                           |

The question wording, chips and budget ranges are used as they are in the contract and stay
**draft until Raja confirms** (D18); nothing in the web app copies them.

### Mock-only choices (to check against Developer A's routes)

- A describing answer under 25 characters gets the follow-up.
- Skipping a question that is already answered (after Back) keeps the answer.
- The scan "fails" for hosts containing `unreachable`, `blocked` or `empty` and for IP addresses.

### Evidence

- apps/web: `pnpm typecheck`, `pnpm lint`, prettier: clean; `pnpm vitest run`: **60 files, 516
  tests pass**; `pnpm build` passes (route `/b/[businessId]/onboarding`).
- Not checked in a browser or on staging: the Render API is not live yet.

### Open with Developer A

- The onboarding, scan and dashboard routes (Week 2 days 9–10). When they merge, remove the
  `onboarding` and `dashboard` groups from `NEXT_PUBLIC_API_MOCKS` and re-run the page tests.

## 9. Contacts integration (18 Dec 2026)

Branch `dev-b/week2-contacts`, from `main` at 878c535. (Section 8, onboarding, merged as #34; merged into this branch.)

**Status: built against the merged contracts (#31) and mocks.** Developer A's contacts routes
are not on `main` yet (Week 2 day 11), so the screens run on the `contacts` mock group until they
are.

### Built

| Piece                                                                                                                                                                                                                                             | Files (`apps/web/src/`)                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Endpoints: contacts, lead status, delete and restore, timeline, notes, consent, tags, custom fields, duplicates (Idempotency-Key where the contract asks)                                                                                         | `lib/api/endpoints-contacts.ts`                                                                           |
| Contract ↔ view model: single-choice values (choice ID ↔ label), archived fields hidden, tag names → IDs for the filter, changed-only edits, server phone/email errors on the field, one sentence per timeline event (unknown types never hidden) | `components/contacts/contacts-adapter.ts` (+ test)                                                        |
| View model: sources are the contract's (`whatsapp`, `email` instead of `chat`); a `note` timeline kind                                                                                                                                            | `components/contacts/contact-model.ts`                                                                    |
| Record consent by hand with the wording (D19) and add a note, on the contact page (Owner, Admin, Editor)                                                                                                                                          | `components/contacts/record-consent-form.tsx`, `add-note-form.tsx` (+ tests in `contact-detail.test.tsx`) |
| Pages: `/contacts` (filters, pages, duplicate count, Add contact, Undo after delete), `/contacts/{id}`, `/contacts/duplicates`, `/contacts/fields`; "Contacts & Leads" sidebar path                                                               | `app/b/[businessId]/contacts/` (+ `contacts-pages.test.tsx`)                                              |
| `contacts` MSW group: filters, cursor pages, phone normalising, duplicate flags (a dismissed pair stays dismissed for the same values), 30-day restore, 404 for other businesses and deleted contacts, roles                                      | `mocks/contacts.ts`, `mocks/contacts-state.ts` (+ `contacts.test.ts`)                                     |

Delete and Undo need `contacts.delete` (Owner, Admin); custom fields need `business.settings`.
The API checks every permission again.

### Not built yet

- Erase ("delete my data", Owner + recent sign-in, a job).
- Renaming or deleting tags, and editing a custom field (rename, reorder, choices): the routes
  are in `endpoints-contacts.ts`, the screens are not.
- The consent history list (`GET …/consents`) and the "Leads" preset in the list.
- Import and export: the next PR.

### Evidence

- apps/web: `pnpm typecheck`, `pnpm lint`, prettier: clean; `pnpm vitest run`: **63 files, 542 tests pass** (with #34 merged in); `pnpm build` passes (four contacts routes).
- Not checked in a browser or on staging: the Render API is not live yet.

### Open with Developer A

- The contacts routes (Week 2 day 11). When they merge, remove `contacts` from
  `NEXT_PUBLIC_API_MOCKS` and re-run the page tests.
- The mock normalises Indian numbers only; the API uses the business's country.

## 10. Contact import and export (18 Dec 2026)

Branch `dev-b/week2-contacts-import`, from `main` at 85910c5 (#35 merged).

**Status: built against the merged contract (`shared/contact-imports.ts`, #31) and mocks.** Developer
A's import and export routes and jobs are not on `main` yet (Week 2 day 12), so the screens run on
the new `contact-imports` mock group until they are.

### Built

| Piece                                                                                                                                                                                                                                                                   | Files (`apps/web/src/`)                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Endpoints: create (signed upload link), complete, read, start, cancel, error-report link; export, read, link (Idempotency-Key on create, complete, start, cancel and export)                                                                                            | `lib/api/endpoints-contact-imports.ts`                                                    |
| Contract ↔ wizard: preview and fields, failure reasons in plain words, progress and report from the server's counts only, the start body (every column once, offered fields only), consent options from `IMPORT_CONSENT_OPTIONS` (since #90), export filters from the list's filters | `components/contacts/import-adapter.ts` (+ test)                                          |
| Wizard: "How and when did they agree?" for `consented` (5–500 characters, shown in the summary), and the matching text now says what the contract does (fills empty fields, adds tags, never overwrites; a row matching two contacts is flagged)                        | `components/contacts/import-wizard.tsx`, `import-model.ts` (+ test)                       |
| `/contacts/import`: upload straight to storage, read the preview every 2 s, columns → consent → import, report and error-report download; `?import=` so a reload picks the import up again; Viewers see who can import                                                  | `app/b/[businessId]/contacts/import/` (+ `import-export-pages.test.tsx`)                  |
| Contacts list: "Import contacts" (`drafts.write`) and "Export CSV" (`contacts.export`: Owner, Admin) with the current filters; "Leads only" narrows to open leads (new, contacted) and refuses an export that can match nothing rather than send an empty filter        | `app/b/[businessId]/contacts/contacts-page.tsx`, `components/contacts/contact-export.tsx` |
| Onboarding "Import contacts" next step now links to `/contacts/import`                                                                                                                                                                                                  | `components/onboarding/onboarding-adapter.ts`                                             |
| `contact-imports` MSW group: real-type check from the first bytes, matching and merging rules, consent records, error report, export CSV (UTF-8 with BOM, `neutraliseCsvCell`), roles, 404 for other businesses                                                         | `mocks/contact-imports.ts` (+ test)                                                       |

The consent wording is the contract's (`consent-wording.ts`), **approved by Raja on 30 Dec 2026** (D19).

### Mock-only choices (to check against Developer A's routes)

- The mock does not read the file: the preview is six canned rows (one updates the first contact,
  one fails, one repeats the first row). Names containing `empty` or `huge` fail.
- `reading` and `importing` finish on the next read; an export finishes on its first read.
- The error-report link needs `drafts.write`, as the import routes; reading an export needs
  `contacts.export`.

### Not built yet

- Cancelling an import while it runs (the route exists; there is no button).
- A fresh link for an export whose 15-minute link expired (the dialog asks to export again; the
  contract allows a new link for 24 hours).

### Evidence

- apps/web: typecheck, lint: clean; `pnpm vitest run`: **66 files, 557 tests pass**; `pnpm build` passes
  (route `/b/[businessId]/contacts/import`).
- The page test sends the upload with `fetch` instead of XMLHttpRequest (jsdom's XHR cannot send a
  File through MSW); `putSignedUpload` has its own tests (`lib/api/upload.test.ts`).
- Not checked in a browser or on staging: the Render API is not live yet.

### Open with Developer A

- The import and export routes and jobs (Week 2 day 12). When they merge, remove
  `contact-imports` from `NEXT_PUBLIC_API_MOCKS` and re-run the page tests.

## 11. Day 14 and Week 2 summary (22 Dec 2026)

Branch `dev-b/day14-week2-wrapup`, from `main` at c605ec2 (#45 merged).

**Status: Review.** The Week 2 screens left open on routes that are already live are built and
tested; the Week 2 staging suite is written; one phone-width fix. Not run on staging (see Evidence).

### Built on Day 14

| Piece                                                                                                                                                                                                | Files (`apps/web/src/`)                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consent history on the contact page (`GET …/consents`): every grant and withdrawal with how, when, wording, IP and who recorded it; loaded only when opened; Load more; reloads after Record consent | `components/contacts/consent-history.tsx` (+ test), `contact-detail.tsx` (slot), `[contactId]/contact-page.tsx`                                      |
| Tags: list with contact counts, rename (dialog, duplicate-name check), delete with "removed from N contacts" confirmation; Owner and Admin only                                                      | `components/contacts/tag-settings.tsx` (+ test)                                                                                                      |
| Custom fields: rename, change choices (a renamed choice keeps its ID, so contacts keep it; `choice_in_use` shown in the dialog), move up and down (positions swapped, ties given distinct values)    | `custom-field-settings.tsx`, `contact-model.ts` (`validateCustomFieldEdit`), `contacts-adapter.ts` (`toUpdateCustomFieldBody`, `swapFieldPositions`) |
| `/contacts/fields` is now "Tags and custom fields" (both cards)                                                                                                                                      | `contacts/fields/contact-fields-page.tsx`, `page.tsx`, link on the list                                                                              |
| Leads preset: Everyone / Leads switch on the list and an "Open leads" lead status, sent as `LEADS_PRESET` (new or contacted)                                                                         | `contact-list.tsx`, `contact-model.ts`, `contacts-adapter.ts`                                                                                        |
| Stop a running contact import (`POST …/imports/{id}/cancel`) after a confirmation; contacts already imported stay                                                                                    | `import-wizard.tsx`, `contacts/import/contact-import-page.tsx`                                                                                       |
| Card header actions wrap under the title on narrow screens (fixes the Brain editor overflow at 375 px noted on Day 10)                                                                               | `components/ui/card.tsx`                                                                                                                             |
| Week 2 staging suite: onboarding chat and Brain open, add contact + record consent + consent history, Leads view and settings page, media upload, no sideways scroll at 375 px on Week 2 pages       | `e2e/week2.spec.ts`                                                                                                                                  |

Also: Prettier applied to nine `apps/web` files merged unformatted on 21 Dec (formatting only).

### Evidence

- `apps/web`: `pnpm typecheck`, `pnpm lint`, `pnpm format:check` clean; `pnpm vitest run`: **72 files,
  605 tests pass** (was 70 / 570); `pnpm build` passes.
- `playwright test --list` picks up the 5 new tests. **Not run against staging**: this machine has
  no staging URL, Clerk test seats or browsers. Run `pnpm test:e2e` with the Week 1 variables.
- No visual check in a browser; the 375 px check is in the e2e suite.

### Week 2 by day (Dev B)

| Day | Deliverable                                       | State                                                                                           |
| --- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 8   | Brain editor, AI draft Accept/Reject              | Done, on A's live routes (#20, #33)                                                             |
| 9   | Write with AI, brochure upload, confirm card      | Done, on A's live routes (#22, #33)                                                             |
| 10  | Chat onboarding, scan, empty dashboard            | Done, on A's live routes (#23, #27, #34, #44)                                                   |
| 11  | Contacts list, page, consent, tags, fields, dupes | Done (#24, #35, #45; Day 14 adds history, tag and field management, Leads preset)               |
| 12  | Import and export; media library full stack       | Media done on B's own API (#38). Import/export screens done (#28, #36); **A's routes not live** |
| 13  | Meta connect and asset picker                     | Screens on the D23 contract (#29, #43); **A's Meta routes not live**                            |
| 14  | Staging E2E, a11y/responsive pass, summary        | This branch; staging run pending                                                                |

**Exit gate.** "User completes onboarding" and "AI drafts visibly unaccepted until confirmed": met on
live routes (unit and page tests). "Contacts and media work on staging": covered by the new suite,
not yet run there.

### Open

- Developer A: contact import/export routes and jobs (Week 2 day 12); Meta connector routes (day 13).
  When each lands, run the import and Meta screens against it (no mock group is on by default).
- Raja: onboarding wording (D18) is still draft. The consent wording (D19) was approved on 30 Dec 2026.
- Week 1 Day 1, Vercel preview: done. Pull requests now get a Vercel preview (project `marketing-os-staging`, first seen on #46). Section 1 above was written before it existed.
- Week 3 Day 15 (ad account picker and health checks) needs A's Week 3 day 15 contracts.

## 12. Day 15 handoff (22 Dec 2026, Week 3)

Branch `dev-b/day15-ad-account-checks`, from `main` at 4133d39 (#47 merged).

**Status: Review.** Built against the D23 contract and the `connections` mocks. Developer A's Meta
routes are not on `main` yet, so nothing here has run against Meta or staging.

### Built

| Piece                                                                                                                                                                                                 | Files (`apps/web/src/`)                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Ad account checks from contract fields only: status (and missing access), currency and time zone against the business's, payment method, Pixel (shared, chosen, events in the last 7 days), Page; `fail` blocks ads, `warning` does not, `unknown` when Meta did not say | `components/meta/ad-account-checks.ts` (+ test)                                              |
| "Can ads run?" card: Ready for ads / Ads cannot run, the reasons to fix first, then each check with OK / Check / Blocks ads / Unknown                                                                    | `components/meta/ad-account-health-card.tsx` (+ test)                                        |
| Picker: every problem and warning on an asset, not only the first; warnings now shown (they were computed but never displayed)                                                                       | `components/meta/meta-model.ts`, `meta-asset-picker.tsx` (+ tests)                           |
| Settings → Connected accounts shows the card above the picker; Refresh reads the accounts again every 2 s until `syncing` is false (at most 2 minutes) instead of once                                | `settings/connections/connections-page.tsx` (+ test)                                         |
| Contract request for spend cap, linked Page, Meta's reason, default Page and the refresh job                                                                                                          | `docs/contract-requests/meta-ad-account-checks.md`                                           |

### Not built (waits on Developer A, see the request)

- Spend cap, the account's linked Page, Meta's own reason, and choosing a default Page: no fields or
  route in the contract yet.
- Running the checks on GrowSpark's real account: the Meta routes (Week 2 day 13) are not live.
