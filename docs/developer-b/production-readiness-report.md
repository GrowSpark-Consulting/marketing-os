# Production readiness, 28 Dec 2026

**Decision: NO-GO for production.** The code up to day 20 is on `main`, and the day 21 screens are ready for review. It has not been proven on a
deployed API, with real Meta accounts or on Cloudflare R2, the public legal text is not approved, and
publishing is switched off: a submitted campaign ends as `publishing_off`, with nothing on Facebook.

**Decision needed from the team:** merge the day 21 screens, then clear blockers 8, 6 and 1 in that order
([external-blockers.md](external-blockers.md)); they unlock every check still open.

**The statuses.** _Mock verified:_ component and browser tests against the mock API. _Locally verified:_ also
tested with a real PostgreSQL. Nothing is staging verified or verified with a real integration.

| Area                  | Status                   | Evidence                                                                                                    | Remaining work                                     |
| --------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Campaign Step 3       | Mock verified            | #66: component tests; browser at four widths                                                                | real image upload to Meta (1, 2, 8)                |
| Campaign Step 4       | Mock verified            | #66, as above                                                                                               | a real form and a real page (1, 2, 8)              |
| AI ad copy            | Mock verified            | #66, as above                                                                                               | quality of real answers (8)                        |
| AI audiences          | Mock verified            | #66, as above                                                                                               | Same (1, 8)                                        |
| AI policy check       | Mock verified            | #66, as above                                                                                               | Same (8)                                           |
| Campaign checklist    | Mock verified            | #66, as above                                                                                               | staging (8)                                        |
| Spend limit           | Mock verified            | #66: wizard and Connected accounts                                                                          | Raja confirms the numbers (9)                      |
| Campaign submission   | Mock verified            | #74: refusals, double click, lost answer, roles; browser at four widths                                     | staging (8)                                        |
| Campaign status page  | Mock verified            | #71: all 12 statuses, polling, retry, delete; browser at four widths                                        | a real campaign (11)                               |
| Running campaigns     | Mock verified            | Day 20: pause, resume, budget, pause all, numbers, warnings, roles; browser at four widths. Day 21: on hold | A real campaign (11), staging (8)                  |
| Meta dashboard        | Mock verified            | Day 21: numbers per currency, Explain, roles, errors; layout checked with sample data at three widths       | Real numbers (11), staging and real AI answers (8) |
| Payment method        | Mock verified            | #71: the window is a stand-in in the tests                                                                  | Try with real Meta (12)                            |
| Campaign from a visit | Locally verified         | #73: `utm_campaign` and `utm_content` back to our IDs, with PostgreSQL 18                                   | used by the Week 4 forms                           |
| Media Library         | Locally verified         | On `main`; API and worker tests with PostgreSQL, Redis and MinIO in CI                                      | R2 (6), staging (8)                                |
| Media module boundary | Locally verified         | On `main`; #72 adds the file size: ten tests with PostgreSQL 18                                             | Developer A switches the gateway to it             |
| Meta Connect          | Mock verified            | On `main`; component tests; browser                                                                         | Meta app (1), real account (2), staging (8)        |
| Contacts              | Mock verified            | On `main`; component tests; Developer A's API tests in CI                                                   | Staging (8)                                        |
| Import/Export         | Mock verified            | As above                                                                                                    | Wording (4), R2 (6), staging (8)                   |
| Contacts Erase        | Mock verified            | As above                                                                                                    | Staging (8)                                        |
| Onboarding            | Mock verified            | On `main`; component tests; browser                                                                         | Wording (4), staging (8)                           |
| Business Brain        | Mock verified            | As above                                                                                                    | Staging (8)                                        |
| Dashboard             | Mock verified            | As above; link to Campaigns added in #68                                                                    | staging (8)                                        |
| Privacy               | Waiting for Raja         | The page is public on staging; its text is a placeholder                                                    | Approved text (3)                                  |
| Data deletion         | Mock verified            | Component tests; the page loads on staging, its API does not exist there                                    | Meta app (1), support email (5), staging (8)       |
| Security              | Locally verified         | [security-findings.md](security-findings.md): nothing critical found                                        | Script policy, which needs staging (8)             |
| Responsive UI         | Mock verified            | 24 pages at 1440, 1024, 768 and 375 px, as Owner and as Viewer: no sideways scroll                          | Real devices                                       |
| CI                    | Passes, with flaky tests | Main job green on #64, #65 and #66                                                                          | Two database tests failed once each (below)        |
| Staging               | Externally blocked       | Web app answers 200, the API 404 (28 Dec)                                                                   | Render (8)                                         |

## Test results

| Kind                       | What ran on 28 Dec 2026                                                  | Result                                                       |
| -------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Unit, MSW and component    | `vitest run` in `apps/web`, on the branch of #74                         | 90 files, 859 tests pass                                     |
| Static checks              | Type-check, ESLint and Prettier for `apps/web`                           | Pass                                                         |
| Build                      | Production build of the web app, on #74                                  | Pass                                                         |
| Browser with mocks         | Wizard walk-through and all pages, in Chromium                           | Pass                                                         |
| `packages/media`           | Integration tests, on Developer B's computer with a temporary PostgreSQL | 10 tests pass                                                |
| API and worker integration | CI on #64, #65 and #66 (PostgreSQL, Redis, MinIO)                        | Pass; #65 on the second run                                  |
| Staging, real Meta, R2     | Nothing                                                                  | **Not run.** Last staging run: 24 Dec, 10 passed, 12 skipped |

**Flaky tests (Developer A's code).** Two tests of simultaneous database changes failed once each on branches
that do not touch that code: "two saves of the same phone at the same moment" (`contacts.integration.test.ts`,
409 on #65) and "with retries, both finish and the invariant holds" (`transactions.integration.test.ts` in
`packages/db`, P2034 on #67). In both, a transaction still conflicted after its last attempt. Details on #67.

## Go when

1. #70 to #74 are reviewed and merged, and `main` is fully green.
2. The staging API runs and the Playwright suite passes with no skipped test.
3. The R2 checklist and a live Meta connection are recorded as passed.
4. The legal text, consent wording, support address and ad spend numbers are approved.
5. Submitting a campaign works on staging, paused, in a real ad account.
6. The production environment exists, with its own keys.
