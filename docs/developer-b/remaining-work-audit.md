# Developer B: remaining work

Audited on 24 Dec 2026 against `main` at 9982e2c. It adds to `apps/web/docs/week2-status.md`, which
describes how each screen was built. Blocker numbers refer to [external-blockers.md](external-blockers.md).

**In short:** Developer B's Week 2 work and Day 15 are written. Five pull requests (#53 to #57) wait
for review. Nothing has run against a deployed API, real Meta or Cloudflare R2.

| Feature            | Contract                     | Frontend            | Backend                                          | Tests                                                 | Real integration          | PR   | Blockers | Next action                                              |
| ------------------ | ---------------------------- | ------------------- | ------------------------------------------------ | ----------------------------------------------------- | ------------------------- | ---- | -------- | -------------------------------------------------------- |
| Meta Connect       | `shared/connections.ts`, D23 | Done, fixed in #54  | On `main` (A, #50)                               | Component and MSW; A's recorded responses             | None                      | #54  | 1, 2, 8  | Review #54, then a live test                             |
| Ad account checks  | Same                         | Done, fixed in #54  | On `main` (A, #50)                               | Unit and component                                    | None                      | #54  | 1, 2, 7  | Compare with Ads Manager                                 |
| Meta live sync     | Same                         | Manual refresh done | Daily re-check missing (A)                       | Refresh only                                          | None                      | None | 7        | A builds blocker 7                                       |
| Media library      | `modules/media`, D20 to D22  | Done                | Done (B), fixed in #55                           | API and worker with PostgreSQL, Redis and MinIO in CI | MinIO in CI only          | #55  | 6, 8     | Review #55, then the R2 checklist                        |
| Contacts import    | `shared/contacts`, D24       | Done, fixed in #56  | On `main` (A, #49)                               | Component and MSW; A's integration tests              | None                      | #56  | 4, 6, 8  | Review #56                                               |
| Contacts export    | Same                         | Done, fixed in #56  | On `main` (A, #49)                               | Same                                                  | None                      | #56  | 6, 8     | Review #56                                               |
| Contacts erase     | `shared/contacts`, D19       | Done, fixed in #56  | On `main` (A)                                    | Same                                                  | None                      | #56  | 8        | Review #56                                               |
| Onboarding         | `shared/onboarding.ts`, D18  | Done, fixed in #57  | On `main` (A)                                    | Component and MSW                                     | None                      | #57  | 4, 8     | Review #57                                               |
| Dashboard          | `shared/dashboard.ts`, D18   | Done, fixed in #57  | On `main` (A); `connect_facebook` never done (A) | Component and MSW                                     | None                      | #57  | 7, 8     | Review #57                                               |
| Privacy page       | None                         | Done, fixed in #57  | Not needed                                       | Component; browser                                    | Public on the staging web | #57  | 3        | Approved text                                            |
| Data-deletion page | `shared/connections.ts`      | Done, fixed in #57  | On `main` (A, #50)                               | Component; browser                                    | Page only, no API         | #57  | 1, 5, 8  | Review #57                                               |
| CI secret scan     | Not applicable               | Not applicable      | Not applicable                                   | Passes on #53                                         | Not applicable            | #53  | None     | **Merge #53 first**: every other PR stays red until then |

## Order of merging

1. #53, then update the other branches so their secret scan turns green.
2. #54, #55, #56 and #57 in any order. All five were merged together locally without conflicts; types,
   lint and 687 web tests passed on the result.

## Not started, by plan

Day 16 onwards (lead forms, leads inbox, campaign wizard) is not part of this audit.
