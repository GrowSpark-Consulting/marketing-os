# Speed budgets of contacts and dashboards

Measured on 29 December 2026 on a developer's Windows machine with Docker, with 50,000 contacts in one business. The tests
fail when an answer is slower than its budget; on CI, whose machines are shared, the budget is five times as long. Times are the
whole request through the real app (sign-in, permission, query, response), the fastest and the median of five.

| What                                  | Fastest     | Median      | Budget               |
| ------------------------------------- | ----------- | ----------- | -------------------- |
| Contact list, first page of 50        | 15 ms       | 18 ms       | 300 ms               |
| Search a name                         | 14 ms       | 16 ms       | 300 ms               |
| Search one person by email            | 21 ms       | 21 ms       | 300 ms               |
| Search part of a phone number         | 13 ms       | 13 ms       | 300 ms               |
| Search that finds nobody              | 13 ms       | 13 ms       | 300 ms               |
| New leads of a city in 30 days        | 17 ms       | 19 ms       | 300 ms               |
| Contacts with a tag                   | 13 ms       | 14 ms       | 300 ms               |
| One contact                           | 16 ms       | 17 ms       | 150 ms               |
| Tags with counts                      | 45 ms       | 48 ms       | 300 ms               |
| Consent audit                         | 77 ms       | 81 ms       | 1,000 ms             |
| Main dashboard, 90 days, 40 campaigns | 36 ms       | 40 ms       | 300 ms               |
| Main dashboard, what to do today      | 61 ms       | 66 ms       | 300 ms               |
| Main dashboard, the first time ever   | 1,365 ms    |             | 10,000 ms            |
| Dashboard summary                     | 47 ms       | 62 ms       | 300 ms               |
| Meta dashboard, 40 campaigns, 90 days | 27 ms       | 28 ms       | 500 ms               |
| Segment preview, count and first page | 25 to 60 ms | 26 to 61 ms | 300 ms (CI 1,500 ms) |
| Import of 50,000 rows                 | 107 s       |             | 240 s                |

Tests: `apps/api/src/routes/contacts.perf.integration.test.ts`, `packages/gateway/src/segments/segments.perf.integration.test.ts`,
`apps/worker/src/jobs/contacts/import-pipeline.integration.test.ts`. To see the times, run one with `--silent=false`.

## Rules for such a test

- It writes into a throwaway database (`@marketing-os/db/testing`) and drops it at the end.
- It compares the fastest run with the budget and measures again on a busy machine. A query that is slow by itself still fails.
- One machine runs everything here. When many databases are made and dropped at once, the disk can stand still for 20 to 30
  seconds; so transactions wait up to 15 seconds and jobs try again (week 5, the import test that failed once).
