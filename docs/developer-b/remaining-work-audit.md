# Developer B: remaining work

Audited on 28 Dec 2026 against `main` at f66d502 (days 1 to 19) plus the day 20 pull requests. How ready each
area is: [production-readiness-report.md](production-readiness-report.md). Blocker numbers:
[external-blockers.md](external-blockers.md).

**In short:** everything of Developer B's up to day 19 is merged. The day 20 screens are built and wait for
review; they need the API of #75 (Developer A) first. Publishing is switched off, so no campaign has been made
on Facebook. Nothing has run against a deployed API, real Meta or Cloudflare R2.

## Order of merging

1. #75, the day 20 API (Developer A). Its check fails only because it ran before #76 was merged: merge `main`
   into it once more.
2. The day 20 screens (Developer B). They show the commits of #75 until that is merged.

## Campaigns (days 16 to 20)

| Feature                    | Contract and API                                        | Screen                                                           | Who may change it                         | Missing                                                                                                       | Blockers | Next action                     |
| -------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------- |
| Lead forms and inbox       | `shared/lead-forms`; on `main` (A, #61)                 | #64                                                              | Editor and up                             | Nothing known                                                                                                 | 1, 2, 8  | Staging test                    |
| Steps 1 and 2              | `PATCH …/steps/campaign`, `…/steps/ad_set` (A, #62)     | #65                                                              | Editor and up                             | Nothing known                                                                                                 | 1, 2, 8  | live points in D26              |
| Step 3, the ad             | `PATCH …/steps/ad` (A, #63)                             | #66: one image, carousel, texts per image, image status, preview | Editor and up                             | Video ads: planned for day 22                                                                                 | 1, 2, 8  | live points in D28              |
| Step 4, leads              | `PATCH …/steps/lead_collection` (A, #63)                | #66: instant form, new form beside the wizard, landing page      | Editor and up                             | WhatsApp: the server does not offer it yet                                                                    | 1, 2, 8  | Staging test                    |
| AI ad texts                | `POST …/ad-copy` (A, #63)                               | #66: three texts, one key per click, fills fields only           | Editor and up                             | Quality of real answers unchecked                                                                             | 8        | Try with the real AI on staging |
| AI audiences               | `POST …/audience-suggestions` (A, #63)                  | #66: `apply` sent unchanged                                      | Editor and up                             | Same                                                                                                          | 1, 8     | Same                            |
| AI policy check            | `POST …/policy-check` (A, #63)                          | #66: advice only, gone when a text changes                       | Editor and up                             | Same                                                                                                          | 8        | Same                            |
| Checklist                  | `checklist` on the draft, `POST …/checklist` (A, #63)   | #66: the server's items and order                                | Editor and up                             | Nothing known                                                                                                 | 8        | Staging test                    |
| Monthly spend limit        | `GET`/`PUT …/spend-limit` (A, #63)                      | #66: in step 2 and in Connected accounts                         | Owner, Admin; others read                 | Nothing known                                                                                                 | 9        | Raja confirms the numbers       |
| Submit (day 19)            | `POST …/submit` (A, #69)                                | #74: note for the approver, refusals, one key per submit         | Editor and up; Editors need an approval   | The server does not check which version was seen (S9)                                                         | 8, 11    | Staging test                    |
| Status page (day 19)       | `GET …/campaigns/{id}`, retry, delete, payment (A, #69) | #71: 12 statuses, six steps, list with a status filter           | Editor and up                             | A real campaign; the real payment window                                                                      | 11, 12   | Staging test                    |
| Running campaigns (day 20) | Pause, resume, budget, pause all, numbers (A, #75)      | Campaign page, list, monthly spend limit                         | Editor and up; pause all: Owner and Admin | Real numbers and a real pause; a start is resumed on the campaign page, as there is no Scheduled Tasks screen | 8, 11    | Merge #75, then review          |
| Media helper for Ads       | `packages/media`; file size in #72                      | Not applicable                                                   | Server only                               | The gateway still reads the table itself                                                                      | None     | A switches `readAdMedia` to it  |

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
