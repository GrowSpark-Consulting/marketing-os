# Developer B: remaining work

Audited on 28 Dec 2026 against `main` at 0a1d92a plus Developer B's open pull requests. How ready each area
is: [production-readiness-report.md](production-readiness-report.md). Blocker numbers:
[external-blockers.md](external-blockers.md).

**In short:** everything of Developer B's up to day 19 that can be built without someone else is built and
waits for review in five pull requests (#70 to #74). Publishing is switched off, so no campaign has been made on
Facebook. Nothing has run against a deployed API, real Meta or Cloudflare R2.

## Order of merging

All five have `main` as their base. A later one shows the commits of the earlier ones until those are merged.

| Order | Pull request                                                          |
| ----- | --------------------------------------------------------------------- |
| 1     | #70 The campaign wizard, days 17 and 18 (#65, #66 and #68) for `main` |
| 2     | #71 Status of a submitted campaign, and the list (day 19)             |
| 3     | #74 Submitting a campaign (day 19)                                    |
| Any   | #72 File size in `getMediaForAds`                                     |
| Any   | #73 The campaign a landing page visit came from (for Week 4)          |

## Campaign wizard (days 16 to 19)

| Feature              | Contract and API                                        | Screen                                                           | Who may change it                       | Missing                                               | Blockers | Next action                                      |
| -------------------- | ------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------- | -------- | ------------------------------------------------ |
| Lead forms and inbox | `shared/lead-forms`; on `main` (A, #61)                 | #64                                                              | Editor and up                           | Nothing known                                         | 1, 2, 8  | Review #64                                       |
| Steps 1 and 2        | `PATCH …/steps/campaign`, `…/steps/ad_set` (A, #62)     | #65                                                              | Editor and up                           | Nothing known                                         | 1, 2, 8  | Review #65; live points in D26                   |
| Step 3, the ad       | `PATCH …/steps/ad` (A, #63)                             | #66: one image, carousel, texts per image, image status, preview | Editor and up                           | Video ads: planned for day 22                         | 1, 2, 8  | Review #66; live points in D28                   |
| Step 4, leads        | `PATCH …/steps/lead_collection` (A, #63)                | #66: instant form, new form beside the wizard, landing page      | Editor and up                           | WhatsApp: the server does not offer it yet            | 1, 2, 8  | Review #66                                       |
| AI ad texts          | `POST …/ad-copy` (A, #63)                               | #66: three texts, one key per click, fills fields only           | Editor and up                           | Quality of real answers unchecked                     | 8        | Try with the real AI on staging                  |
| AI audiences         | `POST …/audience-suggestions` (A, #63)                  | #66: `apply` sent unchanged                                      | Editor and up                           | Same                                                  | 1, 8     | Same                                             |
| AI policy check      | `POST …/policy-check` (A, #63)                          | #66: advice only, gone when a text changes                       | Editor and up                           | Same                                                  | 8        | Same                                             |
| Checklist            | `checklist` on the draft, `POST …/checklist` (A, #63)   | #66: the server's items and order                                | Editor and up                           | Nothing known                                         | 8        | Review #66                                       |
| Monthly spend limit  | `GET`/`PUT …/spend-limit` (A, #63)                      | #66: in step 2 and in Connected accounts                         | Owner, Admin; others read               | Nothing known                                         | 9        | Raja confirms the numbers                        |
| Submit (day 19)      | `POST …/submit` (A, #69)                                | #74: note for the approver, refusals, one key per submit         | Editor and up; Editors need an approval | The server does not check which version was seen (S9) | 8, 11    | Review #74                                       |
| Status page (day 19) | `GET …/campaigns/{id}`, retry, delete, payment (A, #69) | #71: 12 statuses, six steps, list with a status filter           | Editor and up                           | A real campaign; the real payment window              | 11, 12   | Review #71                                       |
| Media helper for Ads | `packages/media`; file size in #72                      | Not applicable                                                   | Server only                             | The gateway still reads the table itself              | None     | A reviews #72, then switches `readAdMedia` to it |

Tests: component tests against the mock API, and a browser walk-through at 1440, 1024, 768 and 375 px. #67 has
integration tests against PostgreSQL.

## Week 2 features, checked again

All are on `main` (#53 to #57). Every page was opened as Owner and as Viewer at the four widths with the mock
API: no page scrolls sideways or has a control without a name. The calls the web app makes were compared with
the routes the API registers: none is missing.

| Feature                 | Contract                     | Found in this audit                                                                                                               | Blockers | Next action                     |
| ----------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------- |
| Meta Connect            | `shared/connections.ts`, D23 | The callback page had no heading: fixed in #68                                                                                    | 1, 2, 8  | Live test                       |
| Media library           | `modules/media`, D20 to D22  | Nothing                                                                                                                           | 6, 8     | `media-storage-verification.md` |
| Contacts                | `shared/contacts`            | Nothing                                                                                                                           | 8        | Staging test                    |
| Import and export       | `shared/contacts`, D24       | Nothing. Imports send no new-lead event (worker code)                                                                             | 4, 6, 8  | Staging test, approved wording  |
| Erase                   | `shared/contacts`, D19       | Nothing                                                                                                                           | 8        | Staging test                    |
| Onboarding, Brain       | `shared/onboarding.ts`, D18  | Nothing                                                                                                                           | 4, 8     | Approved wording                |
| Dashboard               | `shared/dashboard.ts`, D18   | "Create your first campaign" had no button: fixed in #68                                                                          | 8        | Staging test                    |
| Scheduled tasks screens | `shared/scheduled-tasks.ts`  | Not built. The API is on `main` (A, #60); the screens are planned with Week 5. A scheduled campaign shows its date without a link | None     | Week 5                          |
| Privacy, data deletion  | `shared/connections.ts`      | Nothing                                                                                                                           | 3, 5     | Approved text and address       |
