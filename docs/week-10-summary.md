# Week 10 summary: hardening before go-live

Written on 31 Dec 2026 by Developer A, for Raja, Developer B and whoever takes the product live.
Branch `week-10-hardening`. Section 4 (go-live blockers) and section 5 (for Raja) need no technical knowledge.

**In one line:** what Developer A built was tested against failures, attacks and data loss, and the weak points found were fixed.
**It is not ready to go live:** nothing has run on a real server or with the real Facebook yet, and a few P0 parts are missing.

## 1. What we found and fixed

### Group 1: security ([full report](reviews/week-10-security-audit.md))

No way was found for one business to reach another's data: all 185 routes were checked. Fixed:

| Weak point                                                                                      | Now                                  |
| ----------------------------------------------------------------------------------------------- | ------------------------------------ |
| Some database errors would have put a customer's phone number or email into our logs and Sentry | Taken out before anything is written |
| Text from the AI provider could reach an error message                                          | Only the kind of error is kept       |
| Large requests were read before the limit per address was checked                               | The limit comes first                |
| Creating businesses and preparing contact files had no limit of their own                       | They have one                        |
| Six known flaws in packages (none in what runs on our servers was high)                         | Two are left, in a build tool only   |

### Group 2: when things go wrong

| What would have happened                                                                                              | Now                                                                      |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **One broken event stopped the background work of every business**                                                    | It is put aside and reported; the rest goes on                           |
| **The database away for longer than about 30 seconds ended repeating work for good**, for example the check for leads | It waits and goes on by itself                                           |
| **When Facebook refused a connection during the campaign sync, nobody was told**                                      | Owners are told, whichever part of the system notices it first           |
| A lost permission on a Facebook Page could stay unnoticed for a day                                                   | Checked at once                                                          |
| A job that made the worker crash stayed "running", and blocked the next contact import                                | After three crashes it is closed, shown as failed and reported           |
| **A person who had been erased could come back**, because Facebook still has the lead                                 | Remembered for 30 days by two Facebook IDs, without name, phone or email |

Tested and already right: the same Facebook message 30 times makes one lead; messages in the wrong order; Facebook down for a
while; publishing that breaks off at any step; the monthly limit reached or lowered while publishing; the AI down, too slow, at
80 % and 100 %, or paused; approvals that expire, are out of date, are clicked twice, or whose person lost the role.

### Group 3: the client's data

- **Deleting a business** leaves nothing in any table and no file. Shown in two halves that use the same code: every table filled and
  then empty (`packages/db`), and the real job with files in every storage area (`apps/worker`).
- **Erasing a person** is checked against every table: no name, phone or email is left. Files that were made before go a little later by
  themselves: an uploaded contact list after 7 days, a contact export after 24 hours (D19). **Exporting a person** holds everything.
- **A test fails when a new table is forgotten** in the deletion, the erase or the export.

### Group 4: running it

- **A restore was rehearsed** on a developer's computer (`pnpm db:rehearse-restore`): 487,045 rows, 2 seconds out and 6 seconds in,
  every count equal. Not yet on Supabase. How to do it for real: [backup-and-restore.md](ops/backup-and-restore.md).
- **All 51 migrations** apply to an empty database in order (CI does it on every change). One would lock a full database for long, and
  it is harmless now because there is no production data. Rules for later: [migration-safety.md](ops/migration-safety.md).
- **Fixed:** a new worker could start before the database was changed for it. It now waits.
- **New:** every five minutes the worker checks whether work gets through, and reports a backlog.
- Every setting of a server, and who enters it: [environment.md](ops/environment.md). What alerts whom: [monitoring.md](ops/monitoring.md).

## 2. Every P0 feature of Developer A

**Built** = in the code and tested in CI, with recorded answers in place of Facebook and OpenAI. **Nothing is "done" by our own definition**
(`DEV-A-EXECUTION-PLAN.md`, section 9): that also asks for proof from staging, and there is no staging server.

| P0 feature (V1 plan)                                                       | State                            | Proof                                                                    | Missing                                                                       |
| -------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Businesses, team, four roles, invitations                                  | Built                            | `team-flow.e2e`, `members`, `invitations`                                | Staging                                                                       |
| Every business isolated (9.3)                                              | Built                            | `business-routes.isolation`, the guard tests of `packages/db`            | Staging                                                                       |
| One business with several brands or branches (9.3)                         | **Not built**                    | One Business Brain and one timezone per business                         | A decision: second business, or build it (section 3)                          |
| Business Brain with "Write with AI"                                        | Built                            | `brain`, `brain-write`, `brain-brochures`                                | Staging, a real OpenAI key                                                    |
| Chat onboarding with website scan (3.8)                                    | Built                            | `onboarding-flow.e2e`, `onboarding`                                      | Raja: wording (D18, D42)                                                      |
| Contacts: list, import, export, tags, own fields, status, source, history  | Built                            | `contacts`, `contact-imports`, `contacts.perf`                           | Raja: consent wording (D19). Files on staging need R2                         |
| Consent per channel; erase and export a person                             | Built                            | `contact-rights`, `erase`                                                | Staging                                                                       |
| Segments                                                                   | **Partly**                       | `contact-segments`, `segments.perf`                                      | **No screen**                                                                 |
| Lead status and customer value                                             | Built                            | `contacts`, `main-dashboard`                                             | Staging                                                                       |
| Connect Facebook, reconnect                                                | Built, **blocked: Meta app**     | `meta-connection`, `meta-sync`                                           | A first real connection                                                       |
| Campaign wizard, goal "Get leads"                                          | Built, **blocked: Meta app**     | `campaign-drafts`, `campaign-ad-steps`, `campaign-publish`               | The controlled test                                                           |
| The other four goals: WhatsApp, website visits, calls, followers           | **Switched off**                 | D26: a setting per business                                              | A real test of each. WhatsApp and website also wait for Developer B's modules |
| Lead form builder, lead inbox                                              | Built, **blocked: Meta app**     | `meta-leads`, `forwarder`                                                | A first real lead                                                             |
| Campaign list, pause, resume, budget                                       | Built, **blocked: Meta app**     | `campaign-management`                                                    | A real campaign                                                               |
| AI ad copy and audiences                                                   | Built                            | `campaign-ad-steps`                                                      | A real OpenAI key: nobody has judged real texts                               |
| Checklist and spend limits                                                 | Built                            | `campaign-checklist`, `ad-spend`, `ad-guardrails`                        | Raja: suggested limits (D27)                                                  |
| Meta Ads dashboard                                                         | Built, **blocked: Meta app**     | `meta-dashboard`                                                         | Our numbers next to Ads Manager                                               |
| Instant reply to a new lead                                                | **Partly, blocked: Developer B** | `lead-response`; settings screen #96                                     | WhatsApp and email sending. The call reminder works                           |
| Approvals inbox, notification bell                                         | Built                            | `approvals`, `gateway`, `policy-matrix`                                  | Staging                                                                       |
| How much the AI may do alone; the business's own limits                    | **Partly**                       | `autonomy`                                                               | **No screen**                                                                 |
| The Owner's switch to pause all AI (9.6)                                   | **Partly**                       | `ai-pause`                                                               | **No screen**                                                                 |
| Which emails I get                                                         | **Partly**                       | D41                                                                      | **No screen**                                                                 |
| Activity log with the AI's reasons                                         | Built                            | `activity`                                                               | Staging                                                                       |
| AI credits: meter, 80 %, 100 %, notice before heavy tasks                  | Built                            | `ai.integration`                                                         | Staging                                                                       |
| AI cost: daily comparison with OpenAI's bill, view per client for us (9.8) | **Not built**                    | Our cost is stored per call                                              | Section 3                                                                     |
| Main dashboard                                                             | Built                            | `main-dashboard`, screen #95                                             | Website, messages and social numbers: Developer B's modules                   |
| Delete a business (9.6)                                                    | **Partly**                       | `business-deletion`, `business-erasure`                                  | **No screen**                                                                 |
| Export a whole business (9.6)                                              | **Not built**                    | Design: D25. Contacts can be exported                                    | Section 3                                                                     |
| Shared list of scheduled work                                              | Built (the screen is P1)         | `scheduled-tasks`                                                        | Staging                                                                       |
| Approval rules, contacts and number intake for B's modules                 | Built                            | `module-actions`, `website-actions`, `website-leads`, `channel-contacts` | Developer B's modules use them                                                |

**Tests in a real browser against the real API** exist only for sign-in and Week 2. Everything later was tested in two halves: the API
with a real database, and the screens with a stand-in API. They have to be tried together in Weeks 11 and 12.

## 3. Bigger work that is left, with a plan

| What                                                                                                                         | Plan                                                                                                                                                                                                             | Who                   | When                           |
| ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------ |
| **Five P0 screens are missing:** pause the AI, how much the AI may do and the limits, segments, delete a business, my emails | The APIs and contracts are ready. The plan (section 0, item 7) gives screens from Week 5 on to the owner of the module, so to Developer A, but Developer B has built the screens in `apps/web` so far: agree who | A and B               | Before Week 11                 |
| AI cost per client, and the daily comparison with OpenAI                                                                     | A nightly job reads OpenAI's cost report (it needs a separate admin key) and reports a difference; `pnpm ai:costs` lists our cost per business. No screen in V1                                                  | Dev A                 | When the OpenAI projects exist |
| Several brands or branches in one business                                                                                   | Recommended for V1: each brand is a business of its own, which works today. Building it touches most tables                                                                                                      | Raja decides          | Before the first such client   |
| Export a whole business                                                                                                      | D25 is the design; it plans this for the move to SaaS. If "every business can export its data" must hold from day one, a file with all tables is a smaller first step                                            | Raja decides, Dev A   | After go-live                  |
| Redis lost: planned campaign starts and the check for leads do not come back by themselves                                   | An hourly check puts late tasks back in line. It reads task IDs across businesses, so CLAUDE.md rule 8 asks for approval first. Until then: [by hand](ops/backup-and-restore.md)                                 | Dev A, after approval | Before the first client        |
| Files have no backup                                                                                                         | A nightly copy to a second bucket, or accept it for V1                                                                                                                                                           | Raja decides          | Before the first client        |
| Alerts are written, not switched on                                                                                          | [monitoring.md](ops/monitoring.md), section 1, on the day Sentry and Render exist                                                                                                                                | Dev A                 | With staging                   |
| Errors in the browser are not reported anywhere                                                                              | Sentry in `apps/web`                                                                                                                                                                                             | Dev B                 | Before go-live                 |

## 4. What stops us from going live, in plain words

In this order; the first three hold up most of the others.

1. **There is no server.** Render needs a payment card. Until then nobody can use the product, and we cannot test it for real. _Raja_
2. **There is no Facebook app, and the company is not verified with Meta.** This has the longest wait. GrowSpark's own ads need only
   the app; **clients** also need Meta's review, for which we have to record videos. _Raja, then Developer A_
3. **There is no place for files.** Photos, videos, imports and exports need the Cloudflare account. _Raja_
4. **The legal texts are not approved:** privacy policy, terms, and the sentence with which a client confirms consent. _Raja, the CA_
5. **There is no confirmed support email address.** It is shown to the public on the data-deletion page. _Raja_
6. **No real ad has ever run through the product.** The two-step test is ready: first without money, then a small real campaign
   that somebody watches. _Developer A, Raja_
7. **Website, blog, WhatsApp, email and social media are not finished.** V1 as planned needs them, and the instant reply to a new
   lead cannot be sent without WhatsApp or email. _Developer B_
8. **Five screens are missing** (section 3), among them the switch that stops all AI. _Developers A and B_
9. **Nobody would hear of a failure:** no Sentry project, and only one person who could react. _Developer A, Raja_
10. **Production does not exist:** its own database, sign-in, keys, email domain, OpenAI project with a spending limit, and a first
    restore rehearsal. _Developer A, after Raja's payments_

## 5. For Raja

**To arrange:** points 1 to 5 above, access to a real Facebook business account, and the test campaign (budget, offer, image).

**To decide.** Where there is a proposal, it is already built that way:

1. An Owner cancels the planned start of a campaign. May an **Editor** start it again without asking? Today: yes. Proposal: no, only
   an Owner or Admin.
2. Backups: every day (up to 24 hours can be lost), or every moment for about **USD 100 a month more per client**? The V1 plan asks for
   the second. Proposal: decide for each client, and begin with daily backups for GrowSpark.
3. Files without a backup in V1: acceptable?
4. Who is the **second person** with access to the servers and passwords?
5. A client with several brands: one business per brand in V1?
6. The suggested monthly ad limits, ₹10,000 to ₹1,00,000 (D27).
7. At most one instant reply per person in 24 hours, and a reminder to call after 2 hours (D44).
8. The dashboard's limits: 24 hours, 25 % and 5 leads (D46), and what its numbers mean (D45).
9. The wording of the onboarding chat (D18, D42).

## 6. For Developer B

- **No new enum values and no change in any contract this week.**
- **Your media job** (`apps/worker/src/jobs/media/process.ts`), optional: when the worker crashes three times on the same file, the queue
  now gives the job up (`worker_crashed`). Your clean-up closes the row a day later, as before. Pass `givenUp` to `defineJob(...)`, as
  `apps/worker/src/jobs/contacts/` does, and the user sees "failed" at once.
- **A new table that points at a contact** needs the foreign key, a line in `b-tables.ts` and the new field `person` (where it appears in a
  person's export, or why not). A test tells you when one is missing.
- `createMediaFolder` takes no `Idempotency-Key`: a double click, or a repeat after a lost answer, shows an error although the folder was made.
- Your `.env.example` does not name `NEXT_PUBLIC_MOCK_AI_PAUSED` and `NEXT_PUBLIC_MOCK_PUBLISHING`.
- Five P0 screens have no owner yet (section 3). Their APIs are described in `docs/api/week-5-contract-answers.md` and
  `docs/api/week-6-contract-answers.md`, and the deletion in `docs/api/business-deletion.md`.
- The web app reports no errors to Sentry.

Small clean-up asked for this week: the comment above `version` in `packages/contracts/src/shared/campaign-drafts.ts` was already
right; `docs/api/week-4-contract-answers.md` is corrected.
