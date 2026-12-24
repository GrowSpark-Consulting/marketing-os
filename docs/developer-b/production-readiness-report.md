# Production readiness, 24 Dec 2026

**Decision: NO-GO for production.** The code is ready for review. It has not been proven on a deployed
API, with real Meta accounts or on Cloudflare R2, and the public legal text is not approved.

**Decision needed from the team:** review and merge #53 to #57, then clear blockers 8, 6 and 1 in that order
([external-blockers.md](external-blockers.md)); they unlock every check still open.

| Area              | Status             | Evidence                                                                                                    | Remaining blocker                            |
| ----------------- | ------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Meta Connect      | Mock verified      | #54: component and MSW tests; main CI job green                                                             | Meta app (1), real account (2), staging (8)  |
| Ad account checks | Mock verified      | #54: unit and component tests                                                                               | Real account (2)                             |
| Meta live sync    | Not implemented    | The daily job checks only the token; manual refresh exists                                                  | Developer A (7)                              |
| Media Library     | Locally verified   | #55: API and worker tests with PostgreSQL, Redis and MinIO, run in CI rather than on a developer's computer | R2 (6), staging (8)                          |
| Contacts Import   | Mock verified      | #56: component and MSW tests; Developer A's API tests in CI                                                 | Wording (4), R2 (6), staging (8)             |
| Contacts Export   | Mock verified      | #56, as above                                                                                               | R2 (6), staging (8)                          |
| Contacts Erase    | Mock verified      | #56, as above                                                                                               | Staging (8)                                  |
| Onboarding        | Mock verified      | #57: component and MSW tests; browser at three widths                                                       | Wording (4), staging (8)                     |
| Dashboard         | Mock verified      | #57, as above                                                                                               | Staging (8)                                  |
| Privacy           | Externally blocked | The page is public on staging without sign-in; the text is a placeholder                                    | Approved text (3)                            |
| Data Deletion     | Mock verified      | #57: component tests; the page loads on staging, its API does not exist there                               | Meta app (1), support email (5), staging (8) |
| Security          | In progress        | `security-findings.md` (#57): nothing critical found; script policy still open                              | Staging (8), for the script policy           |
| CI                | In progress        | #53 fully green; #54, #55, #56: tests and build green, secret scan red                                      | Merge #53                                    |
| Staging           | Externally blocked | Web app up; sign-in tests pass; the API address answers "no server"                                         | Render (8)                                   |

## Test results

All commands ran on 24 Dec 2026.

| Kind                       | What ran                                                           | Result                                                                                                        |
| -------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Unit, MSW and component    | `vitest run` in `apps/web`, all five branches merged locally       | 78 files, 687 tests pass                                                                                      |
| Static checks              | `pnpm run typecheck`, ESLint for `apps/web`, same merge            | Pass                                                                                                          |
| Build                      | `next build` per branch                                            | Pass                                                                                                          |
| Browser with mocks         | 13 signed-in pages in Chromium at 1440, 768 and 375 px, same merge | No page crashed or scrolled sideways                                                                          |
| API and worker integration | CI on #54, #55 and #56 (PostgreSQL, Redis)                         | Pass                                                                                                          |
| Storage integration        | CI on #55 (MinIO)                                                  | Pass                                                                                                          |
| Staging                    | `playwright test` against the staging web app                      | 10 pass, **12 skipped** because there is no staging API. The staging build is `main`, not these pull requests |
| Real Meta                  | Nothing                                                            | **Not run**                                                                                                   |
| Cloudflare R2              | Nothing                                                            | **Not run**                                                                                                   |
| Production                 | Nothing: there is no production environment                        | **Not run**                                                                                                   |

API, worker and storage tests did not run on Developer B's computer, which has no Docker.

## Go when

1. #53 to #57 are reviewed and merged, and `main` is fully green.
2. The staging API runs and the Playwright suite passes with no skipped test.
3. The R2 checklist and a live Meta connection are recorded as passed.
4. The legal text, consent wording and support address are approved.
5. The daily re-check (blocker 7) is live, or its absence is accepted in writing.
6. The production environment exists, with its own keys.
