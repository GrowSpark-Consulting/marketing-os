# Week 2 summary (project days 8–14)

Written on Day 14, 26 Dec 2026, by Developer A against `main` at 79e2c97 plus the Day 14 pull request
(#59). Week 2 plan: `docs/Week-2-Backend-Plan.pdf`. Developer B's own status: `docs/developer-b/`
(audit, blockers, readiness report, 24 Dec).

**In one line:** the code for Week 2 is on `main` and green in CI (PostgreSQL, Redis, MinIO), except the
scheduled-task registry **API**, which is now the first task of Day 15. Nothing has run on a deployed
staging API yet, because Render and R2 are not purchased; Meta has only run against recorded responses.

## 1. Exit criteria (Week 2 plan section 2)

| #   | Criterion                                                                                                                    | Status                                      | Proof / reason                                                                                                                                                                                                                                                                                                                                           | Owner                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| 1   | New user signs up, creates a business, completes chat onboarding (suggestions, scan, confirm card, summary), empty dashboard | **Partly**: done in the API, not on staging | `apps/api/src/routes/onboarding-flow.e2e.test.ts` (with website, without, with AI unavailable), `onboarding.integration.test.ts`; PRs #39, #41; web #34, #44, #57. Staging: no API deployed                                                                                                                                                              | A (deploy), B (screens done) |
| 2   | Every Brain field has "Write with AI"; AI fields stay drafts until accepted                                                  | **Done**                                    | `brain-write.integration.test.ts`, `apps/worker/src/jobs/brain/write.integration.test.ts`; D17; #39, #33                                                                                                                                                                                                                                                 | A / B                        |
| 3   | Brain changes become search memory automatically                                                                             | **Done**                                    | `brain.changed` outbox → embed job; `packages/db/src/brain-memory.integration.test.ts` (incl. "never returns another business's chunk"); #32                                                                                                                                                                                                             | A                            |
| 4   | Onboarding AI counted in credits, no cost notice, onboarding works when AI is unavailable                                    | **Done**                                    | `onboarding-flow.e2e.test.ts` (AI unavailable → starter pack); `ai_feature_tiers` notice off for onboarding tasks; #41                                                                                                                                                                                                                                   | A                            |
| 5   | Every scheduled job goes through the registry; the API can list, pause, reschedule, cancel, run now and retry                | **Partly**                                  | Done: `scheduleTask` + `scheduled_tasks` + worker status updates (`packages/queue/src/schedule.integration.test.ts`, `define-job.integration.test.ts`), CI guard against direct delayed/repeat jobs, contract `shared/scheduled-tasks.ts`. **Not built: the eight registry routes** (moved in the Week 1 summary to "later in Week 2" and not picked up) | A, **Day 15**                |
| 6   | Contacts end to end: create, edit, search, tags, custom fields, consent per channel, lead status, timeline, duplicates       | **Done**                                    | `contacts.integration.test.ts`, isolation suite; D19; #42, #35, #45, #46                                                                                                                                                                                                                                                                                 | A / B                        |
| 7   | Contacts import (CSV, Excel) with a validation report; leads export to CSV                                                   | **Done** (MinIO)                            | `contact-imports.integration.test.ts`, worker `import-pipeline`, `export` integration tests; D24; #49, #52, #56. Files in files-temp from Day 14 (#59). R2 not yet                                                                                                                                                                                       | A / B                        |
| 8   | Media library uploads straight to R2 through signed links, with type and size checks                                         | **Dev B: done on MinIO**; R2 pending        | `apps/api/src/modules/media/media.integration.test.ts`, `apps/worker/src/jobs/media/*.test.ts`; #38, #55; `docs/developer-b/media-storage-verification.md`. R2 not purchased                                                                                                                                                                             | **Dev B**                    |
| 9   | GrowSpark connects its Facebook account through Facebook Login for Business; token only in the vault                         | **Partly**: code done, not live             | `meta-connection.integration.test.ts` (recorded Meta responses, token never in a response, log, Sentry or email); D23; #50, #54. Live connect waits for the Meta app set-up and staging                                                                                                                                                                  | A / Raja                     |
| 10  | A second test instance is deployed with the runbook, then removed                                                            | **Not done**                                | Runbook, script with dry run and cost estimate, delete checklist: done (#59, `infra/new-instance.md`, `infra/scripts/instance.mjs`). Deploying was not allowed today (no paid resources); moved to the week Render is paid                                                                                                                               | A                            |
| 11  | The isolation suite covers every new route, and staging runs all of the above                                                | **Partly**: suite done, staging not         | `business-routes.isolation.test.ts` walks the route registry (every Week 2 route, Dev B's media routes and the Meta routes included); signed links: storage and route tests; vector search: `brain-memory.integration.test.ts`. Staging: no API                                                                                                          | A                            |

## 2. What was done this week

| Day | Developer A                                                                                                   | Developer B                                                                |
| --- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 8   | Business Brain tables and API, search memory, scheduled-task registry helper (#31, #32)                       | Brain editor (#33)                                                         |
| 9   | Storage package, safe website reader, scan pipeline, Write with AI, brochures (#37, #39)                      | Onboarding chat and dashboard home (#34)                                   |
| 10  | Chat onboarding backend, empty dashboard, Meta contract (#40, #41)                                            | Meta Connect contracts and mocks (#43), onboarding follow-ups (#44)        |
| 11  | Contacts core, consent check in the gateway, erase (#42)                                                      | Contacts screens, erase (#35, #45)                                         |
| 12  | Contact import and export (#49)                                                                               | Media library full stack (#38), import/export screens (#36, #52)           |
| 13  | Connect with Facebook, Day 15 ad-account contracts (#50)                                                      | Meta connect screens, privacy page, ad account checks (#29, #48, #51, #54) |
| 14  | CI fix, post-merge review, files-temp bucket, dashboard fix, instance runbook script, D25, this summary (#59) | Production-readiness fixes and audit (#55–#58)                             |

### Day 14 (#59), in plain words

- **CI on `main`**: merges are never cancelled and always fully tested; pull requests that change only
  documentation skip the heavy job (still reported as passed). The checks of #54–#56 had been
  cancelled on `main`; they are covered again from this pull request on.
- **Review of Dev B's merged work** that touched A's code (#53, #55): no blocking issue
  (`docs/reviews/post-merge-53-58.md`). `.github/CODEOWNERS` added.
- **files-temp bucket**: contact imports, error reports and exports now live in a third bucket whose
  lifecycle rules delete exports after 1 day and the rest after 7 days, as a backup to our jobs.
- **Dashboard**: "Connect Facebook" now shows as done while the business is connected.
- **New instance**: a script prints every step and an estimated monthly cost (≈ USD 149 per
  production instance, ≈ USD 14 for a test instance, plus OpenAI usage); it creates nothing.
- **Business export design** (D25), for the later move into one SaaS.

## 3. Decisions made this week

| Record                | What                                                                                                                                    |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| D17                   | Business Brain (plan "D8")                                                                                                              |
| D18                   | Chat onboarding (plan "D9"); wording still Raja's to confirm                                                                            |
| D19, D24              | Contacts; import and export                                                                                                             |
| D20 (+ update 26 Dec) | File storage; **files-temp** bucket with prefix keys `{area}/businesses/{businessId}/…` and lifecycle rules                             |
| D21, D22              | Media public address (plan "D10"); media library ownership (Dev B)                                                                      |
| D23                   | Meta connection: system-user token, Graph API v27.0 (plan "D11", "D12")                                                                 |
| D25 (proposed)        | Business export and import design                                                                                                       |
| CLAUDE.md rule 8, D14 | `@marketing-os/db/meta-callbacks` approved as a narrow exception to the "one cross-business read" rule (guarded, tested)                |
| Day 14 team decisions | Old activity entries with file names (before #55) stay (local data only). Daily ad-account re-check and per-ad-account queue are Day 15 |

## 4. Moved items

| Item                                                                       | Moved to                       | Why                                                   |
| -------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------- |
| Scheduled-task registry API (8 routes, contract ready)                     | **Day 15, first task** (A)     | Not picked up in Week 2                               |
| Deploy to staging; Day 10 end-to-end and Meta connect on staging           | The day Render and R2 are paid | Not purchased; cost rule                              |
| Second test instance deploy and delete (`instance-test`, timed)            | The week after staging is live | Not purchased; the dry run is ready                   |
| Daily ad-account re-check in `meta.token_health`; one queue per ad account | Day 15 (A)                     | Team decision, Day 14                                 |
| Business export / import build                                             | Before stage C                 | Week 2 plan: design only                              |
| R2 lifecycle rules applied on Cloudflare                                   | With the R2 purchase           | Locally and in CI they are applied and tested already |

## 5. Open items

| Item                                                                                                                                     | Owner             | When                       |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | -------------------------- |
| Registry API: list, view, pause, resume, reschedule, cancel, run now, retry, with tests and isolation rows                               | A                 | Day 15                     |
| Daily ad-account re-check + notify Owners (Dev B blocker 7); per-ad-account queue (`TODO(day 15)` in the Meta client)                    | A                 | Day 15                     |
| Pay Render and R2, then "The day staging goes live" checklist (`infra/new-instance.md`)                                                  | Raja (payment), A | As soon as paid            |
| Send Dev B the staging API URL and Business A ID                                                                                         | A                 | Go-live day                |
| Meta app set-up (redirect, deauthorise, data-deletion URLs, permissions, App Secret required)                                            | Raja with A       | Before the live connect    |
| **Shared Meta app has one deauthorise and one data-deletion URL**: decide relay vs one app per client before a second instance goes live | Raja + A          | Before the second instance |
| Dev B: test for PATCH media with another business's `folderId`; media `files_deleted_at` + activity entry (review suggestions)           | B                 | Week 3                     |
| Dev B: script policy (CSP) on the web app (her S2)                                                                                       | B                 | Week 3                     |
| Turn on branch protection for `main` (steps in section 9)                                                                                | Nithisha          | Now                        |
| Hard-delete path for `activity_log` when a business is deleted (Week 1 open item)                                                        | A                 | With D25 build             |

## 6. For Raja, in plain words

**Already decided by Raja** (written into the plans): onboarding is a chat with suggestions; the
website link is scanned to pre-fill answers; we pay for AI (no AI key step); every scheduled job is
listed for Module 6; each client instance has its own OpenAI key; without a website, the Instagram
link is saved and read only after Connect with Facebook.

**Proposals waiting for Raja's yes or no:**

1. **Pay for Render and Cloudflare R2.** Staging: about USD 14 a month on Render plus R2's free tier.
   Until then nothing can be tested on a real server.
2. **Meta app set-up** with Developer A: the addresses, the permissions, "require App Secret".
3. **One Meta app for all clients has a catch:** Meta sends "this person removed the app" and "delete
   my data" messages to only one address. Choose: a small forwarder we build, or a separate Meta app
   per client.
4. **Wording**: onboarding questions and chip lists (D18), consent wording for imports (D19), the
   privacy policy (Dev B's checklist), and the support email address.
5. **Each client's OpenAI spending cap** (the hard limit in the OpenAI project).
6. **Business export (D25)**: when to build it, and that users are matched by email when moving.
7. **Week 3 test budget** for one real lead campaign (Week 2 plan section 6), if not given yet.

## 7. Cost and limit risks

- **Production cost per client instance ≈ USD 149 / month** before AI usage: most of it is the
  database's point-in-time recovery (USD 100). Plus shared seats (Render Pro USD 25, Vercel Pro USD 20
  per member). Estimates from the official pages on 26 Dec 2026 (`infra/new-instance.md`).
- **Supabase Free allows only 2 free projects** per organisation: staging plus one test instance.
- **A forgotten test instance keeps costing**: use the delete checklist the same day.
- **R2 price rises** to USD 0.0185 per GB-month in 2027; the media library is the largest user.
- **CI minutes**: the repository is public, so Actions minutes are free today; if it becomes private,
  the free plan includes about 2,000 minutes a month (docs/ops/cost-and-limits.md).
- **Resend Free: 100 emails a day**, shared by invitations, alerts and approvals.

## 8. Week 3 entry check (before Day 15 work starts)

- [x] `main` green with the full suite on every merge (#59).
- [x] Every Week 2 business route in the isolation suite.
- [ ] Registry API built (first Day 15 task) — the Week 3 plan builds on Module 6 actions.
- [ ] Staging API running with `pnpm db:check-hosted` all OK and the seed done (needs Render + R2).
- [ ] Meta app set up and one live connect recorded (D23 "confirm live" points); otherwise Week 3's
      Meta days run on recorded responses only and the live checks move with staging.
- [ ] Dev B has the staging API URL and Business A ID.
- [ ] Branch protection on `main` switched on.

## 9. Protecting `main` (GitHub)

The repository is **public**, so GitHub's free plan includes branch protection and rulesets. If it is
made **private** on the free organisation plan, those protections are **not available** (they need
GitHub Team or higher); CODEOWNERS review requests then also stop being enforceable.

1. GitHub → the repository → **Settings** → **Rules** → **Rulesets** → **New ruleset** → **New branch
   ruleset**.
2. Name: `protect main`. Enforcement status: **Active**. Bypass list: leave **empty** (all five
   collaborators are admins; anyone on the list could skip the rules).
3. Target branches → **Add target** → **Include default branch**.
4. Tick: **Restrict deletions**; **Block force pushes**; **Require a pull request before merging**
   (required approvals: 1; tick "Require review from Code Owners" if both developers agree);
   **Require status checks to pass** → add `Lint, type-check, test, build`,
   `Secret scan (gitleaks)` and `Detect code changes` (they appear once they have run on a pull
   request) and tick "Require branches to be up to date before merging".
5. **Create**. Check: a test push straight to `main` is refused.

A docs-only pull request still passes: the skipped heavy job reports success under its name.

## 10. Security notes (Day 14 review)

- **Website reader** (`packages/core/src/fetch`): only http/https on ports 80/443, no user info in
  the URL; the address is checked inside the connection's own DNS lookup (no rebinding gap); private,
  loopback, link-local, metadata (169.254.169.254, fd00:ec2::254, 100.100.100.200), IPv4-mapped and
  NAT64 ranges refused; at most 3 redirects, each checked; 10 s, 2 MB, decompressed size capped; no
  cookies, proxy or credentials sent. Nothing to fix.
- **Uploads and imports**: server-chosen keys, signed type and size, first-bytes check, zip limits,
  20 MB / 50,000 rows, formula cells neutralised in exports, keys re-checked per business on every
  use; temporary files now in files-temp with lifecycle rules. Nothing to fix.
- **Meta callbacks**: HMAC-SHA256 checked in constant time, idempotent by confirmation code, the
  cross-business read limited to `(business_id, id)` and guarded. Low: an old signed request is not
  refused by age (it can only repeat a removal Meta already asked for); keep, revisit with the live
  payload (D23).
