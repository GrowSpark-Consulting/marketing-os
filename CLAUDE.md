# Marketing OS: rules for every change

Source of truth: `docs/V1-Project-Plan.pdf`, the current week's `docs/Week-N-Backend-Plan.pdf`
(`docs/Week-1-Backend-Plan.pdf` … `docs/Week-4-Backend-Plan.pdf`) and `docs/DEV-A-EXECUTION-PLAN.md`
(section 0: how Dev A and Dev B split the repo). Recorded decisions in `docs/decisions/` override the
PDFs where they differ. If a task conflicts with them, stop and ask.

Precedence when sources disagree: (1) V1 Project Plan and the decisions in `docs/decisions/`,
(2) the Week Backend Plan, (3) this file, (4) chat. A chat decision only counts once it is written down.

## SaaS-ready (V1 plan 9.3, 9.4)

1. One codebase. No client-specific code, branches or forks. Client differences are business settings or feature flags.
2. Every business-owned table has business_id (UUID, NOT NULL, foreign key, first column in its indexes). Global tables (users, platform settings) are listed in docs/global-tables.md; nothing else is global. Every relation states its `onDelete` explicitly, chosen per table (D11). The schema guard test enforces this.
   - A business table that references another business table uses a composite foreign key `(business_id, parent_id)` to a composite unique `(business_id, id)` on the parent, so a row can never point at another business's row (D12). Never `SetNull` / `SetDefault` on such a key (it would clear `business_id`).
   - History tables (activity log, approvals, AI usage, outbox events) use `onDelete: Restrict` (D11).
3. Never query business-owned data with the raw Prisma client. Use the tenant-scoped client from the request or job context (`getContext().db`). CI fails if Prisma, `pg` or the generated client is imported outside packages/db, or raw SQL is called there (ESLint + guard test).
   - On create, pass `businessId: ctx.requireBusinessId()` (Prisma's types require it; the client checks it).
   - No `connect` / `connectOrCreate` / `set` through the tenant client; never write the `business` relation.
   - Raw SQL on business tables only inside packages/db, through `queryRawForBusiness` (binds the business ID, selects `business_id`).
4. A request for another business's data returns 404 with no data. Never 403, never a hint that it exists.
5. IDs are UUID v7. Never expose sequential IDs.
6. Business settings, secrets, connected accounts, domains and templates live in the database, never in environment files. Environment files hold only platform config (database URL, Redis URL, master encryption key, the OpenAI API key, our own platform app secrets).
7. Plans, limits, feature flags and AI model names are data, not code.
8. Every job payload carries businessId; the worker sets the business context before running. From day 8, every scheduled job is also recorded in scheduled_tasks, so it shows in Module 6 Scheduled Tasks.
   - Define jobs with `jobType(...)` + `defineJob(...)` from `@marketing-os/queue` (D14). Payloads hold IDs only: never tokens, prompts or message text.
   - A job caused by a data change is written with `enqueueInTransaction(tx, …)` in the same transaction (outbox). Only `apps/worker` and `packages/queue` may import `@marketing-os/db/outbox-relay` (the one general cross-business read). Approved narrow exceptions, each guarded by ESLint (`eslint/database-guard.js`) and `packages/db/src/guards.test.ts`: `@marketing-os/db/meta-callbacks` (apps/api, apps/worker; reads only `(business_id, id)` of Meta connections for Meta's callbacks, D23, approved Day 13), `@marketing-os/db/meta-webhooks` (apps/api, apps/worker; Meta's lead webhook: Page ID → the one business receiving its leads, and the one-business-per-Page claim, D23, approved Day 16), `@marketing-os/db/meta-forwarder` (apps/api, apps/worker; the forwarder for the shared Meta app: its three global tables of IDs and delivery status, and only the Meta Page IDs with leads on, D23 "Forwarder", Day 22) `@marketing-os/db/site-hosts` (apps/api, apps/worker; a host name → the business and site ID of its live web address, D38, Week 6), `@marketing-os/db/maintenance` (apps/worker; contact erase, expired idempotency-key clean-up, and deleting a whole business, D36: its rows, and the IDs of deletions that stand still), `@marketing-os/db/task-recovery` (apps/worker; the IDs of scheduled tasks that wait for a run, to queue those whose job Redis lost, D49) and `@marketing-os/db/testing` (three large tests by name; a throwaway local database, Week 5). Every function that can look past one business is listed in `docs/cross-business-access.md`; CI fails while one is missing there.

## Security

9. Connected-account tokens (Meta, Google, LinkedIn) are stored only through the vault (AES-256-GCM envelope encryption). Never returned by any API, never logged, never sent to Sentry. The OpenAI key follows the same rules and is read from the environment only inside packages/ai.
   - Use `createVault(...)` from `@marketing-os/vault`: `put`, `get` (decrypts in memory at the moment of use; never keep, log or return the value), `rotate`, `revoke`, `markStatus`, `describe`, `list` (D13). They act on the business of the current context.
   - The `secrets` table is sealed: `ctx.db` cannot reach it, its encrypted columns are omitted by default, and only `packages/vault` may import `@marketing-os/db/vault-store` (ESLint + guard test).
   - Master keys: `VAULT_MASTER_KEYS` / `VAULT_ACTIVE_KEY_VERSION`, environment only, different per environment and client instance. Locally `pnpm vault:keygen`; rotate with `pnpm vault:rotate`.
10. Validate every input with Zod. Shape every response with a schema so no extra field leaks.
11. Check roles in the API with the permission map. The UI hiding a button is not security.
12. Changing a connected account, or deleting a business, needs the Owner role and a recent re-login.
    - Routes that connect, replace or disconnect an account are declared in the route registry with `...CONNECTED_ACCOUNT_CHANGE` (`apps/api/src/auth/connected-account-change.ts`): `business.owner` + `requireRecentLogin`. The router refuses to start if a `business.owner` route lacks `recentLogin: true`, and the vault refuses changes by users who are not an Owner with a recent sign-in in this request (the AI may never change them).
13. Webhooks: verify the signature and store the event ID so a repeat is ignored.
14. Rate-limit by IP and by user. No secrets in the repository; only .env.example.

- Files go only through `packages/storage` (D20): keys are chosen by the server under `businesses/{businessId}/`
  (temporary files in files-temp: `{area}/businesses/{businessId}/`, D20 update of 26 Dec 2026) from the context, never contain the user's file name and are never returned by an API; uploads are signed PUTs
  with type and size checked first, and the real type is checked from the file's first bytes. Only
  `packages/storage` talks to object storage or reads its credentials.

## Data

15. Timestamps are timestamptz in UTC. Each business has a timezone (default Asia/Kolkata) used for display and scheduling.
16. Money is an integer in minor units plus an ISO currency code (150000 + INR = Rs 1,500.00). Never floats.
17. Migrations: prisma migrate only. Never edit an applied migration, never run db push against staging or production. Destructive changes happen in two releases (add new, then remove old).
18. The activity log is append-only. Every user, AI and system write is logged with the actor, and AI actions with a reason.
19. Soft delete for undo; a hard-delete path exists for "delete my data".
    - Every new business-owned table goes into `packages/db/src/business-data/` (`a-tables.ts` / `b-tables.ts`) in the same pull request: deleting a business and the later export go by that list (D36). Things outside our database need a `BusinessEraser` (`docs/api/business-deletion.md`).

## AI

20. Every AI call goes through packages/ai: our platform key from the environment, model from settings, the business's AI allowance and per-user rate-limit check, usage record in credits. Each AI task has a cost tier (light, medium, heavy) in settings; a heavy task runs only after the user has seen its cost estimate. Modules never import the OpenAI SDK directly.

- Call a task through `createAi(...)` from `@marketing-os/ai` (`generateText('content.everyday', …)`); before queueing AI work for a user, call `ai.admit(...)` (allowance, heavy-task confirmation, rate limit). Only packages/ai may import `openai` (ESLint) (D14).
- While an Owner has paused AI (D41) every task answers 409 `ai_paused_by_owner`, except the list in `ai.owner_pause_keeps_running`.
- Users see credits only, never tokens, models or our cost. Our cost is stored in micro-USD (D14, the one exception to rule 16).

21. AI never acts directly. Every action goes through the action gateway (permissions, autonomy level, spend limits, consent, approvals).
    - What needs an approval is data: `action_policies` (D39), one row per action, autonomy level and actor. A new action needs a row (migration); a test fails while it has none.
    - Register each important action with `defineAction(...)` (permission, approval rule, Zod input, job) and run it only through `gateway.execute(...)` from `@marketing-os/gateway` (D16). Owner and Admin actions are self-approved; the AI's and Editors' approval-class actions wait in the Approvals inbox.

## Code quality

22. TypeScript strict. No any without a comment explaining why.
23. Every endpoint has tests: success, invalid input, wrong role, and another business's data. Tests delete what they create: the
    shared clean-up in `packages/db/src/test-cleanup` does it, and fails a run that leaves a business behind.
24. Small pull requests, conventional commit messages. **Merge to `main` only through a pull request with green CI.** Never push directly to `main` and never force-push it. (GitHub branch protection is not available on our plan, so this rule is enforced by us, not by GitHub.)
25. One error format: { error: { code, message, details?, requestId } }. Error codes are listed under API conventions below.
26. When unsure about schema, security or scope: stop and ask. Do not guess.

## Role permissions (D2)

| Action                                                    | Owner             | Admin | Editor | Viewer |
| --------------------------------------------------------- | ----------------- | ----- | ------ | ------ |
| See everything in the business                            | ✓                 | ✓     | ✓      | ✓      |
| Create and edit drafts (ads, pages, posts, messages)      | ✓                 | ✓     | ✓      |        |
| Approve items in the Approvals inbox (V1 plan 9.7)        | ✓                 | ✓     |        |        |
| Invite and remove members, change roles below Owner       | ✓                 | ✓     |        |        |
| Business settings, limits and autonomy level              | ✓                 | ✓     |        |        |
| Connected accounts, delete business, transfer ownership   | ✓ (with re-login) |       |        |        |
| Pause and resume all AI of the business (D41)             | ✓                 |       |        |        |
| Delete contacts, export contacts, delete media (D19, D22) | ✓                 | ✓     |        |        |

## Repository and ownership

pnpm workspace monorepo. Ownership follows `docs/DEV-A-EXECUTION-PLAN.md` section 0:

- `apps/api`, `apps/worker`, `packages/core`, `packages/db`, `packages/vault`, `packages/ai`, `packages/queue`, `packages/gateway`: Dev A.
- `packages/contracts/src/shared/`: Dev A (B reviews). `packages/contracts/src/modules/<module>/`: Dev B (A reviews).
- `packages/db/prisma/schema/a-*.prisma`: Dev A. `b-*.prisma`: Dev B. Never edit the other developer's schema files or migrations.
- `apps/web`, `apps/sites`: Dev B. Do not edit them from Dev A's tasks.
- Media library (D22): Dev B owns `apps/api/src/modules/media/`, `apps/worker/src/jobs/media/`,
  `packages/db/prisma/schema/b-media.prisma` and `packages/contracts/src/modules/media/`; A's registries import
  B's routes and jobs (one line, A reviews). `packages/storage`: Dev A.
- Back-relations on `Business` for B's tables: Dev B adds those lines in `a-business.prisma` in her own pull request,
  with A's review. That is the only edit B makes in an `a-*.prisma` file.
- `infra/`, root config and CI: both review.

## API conventions (frontend builds against these)

- Base path `/api/v1`. User routes under `/api/v1/me`; business routes under `/api/v1/businesses/{businessId}/…` (D5).
- Auth: `Authorization: Bearer <Clerk session token>` (D1).
- JSON is camelCase; the database is snake_case via Prisma `@map` / `@@map`.
- Dates are ISO 8601 strings in UTC. Money is `{ "amountMinor": 150000, "currency": "INR" }`.
- Lists use cursor pagination (`?cursor=…&limit=`, default 20, max 100) and return `{ data, nextCursor }`. A single item is the object itself. No `success` wrapper.
- Error codes: `VALIDATION_ERROR`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `RATE_LIMITED`, `INTERNAL`, `SERVICE_UNAVAILABLE`, `AI_ALLOWANCE_REACHED`, `AI_CONFIRM_REQUIRED`.
  `SERVICE_UNAVAILABLE` (503) means a dependency is temporarily down (database, Redis, OpenAI, Meta): retry later (D9). `INTERNAL` (500) is for bugs.
- Every response carries `X-Request-Id`; the same ID is in logs and Sentry.
- `Idempotency-Key` header is accepted on create and send requests (D15): mark the route `idempotent: true`; a 2xx is replayed for 24 hours with `Idempotent-Replayed: true`, the same key for a different request is 409.

### Contract rules

- Adding a value to an enum (for example a new status) is NOT a safe additive change for Dev B: her screens
  list every value. Announce new enum values to Dev B before the PR, in the contract notes, so she can add them first.

## Working in this repo

- Node 24 LTS (`.nvmrc`), pnpm 11, TypeScript strict. Run `pnpm check` (lint, format check, type-check, tests) before every commit.
- Development is on Windows: every script must work in PowerShell, cmd and Git Bash. Use Node-based tools, not shell-specific commands (`rm -rf`, `cp`, `export X=…`).
- Local PostgreSQL and Redis run in Docker from `infra/docker-compose.yml` on host ports 5434 and 6380.
- Schema change: edit your own `a-*.prisma` / `b-*.prisma`, then `pnpm db:migrate --name <change>` (local only). CI applies all migrations to an empty database and fails on drift. `DATABASE_URL` is the app's (pooled) connection, `DIRECT_URL` the Prisma CLI's (D8).
- Use the current official docs for the installed version of each tool; do not guess APIs from memory.
- `sharp` may be added to the worker for media thumbnails (`allowBuilds` with the reason in the PR); no `ffmpeg` in V1 (D22).
- pnpm installs only versions at least one day old (`minimumReleaseAge`). Never add `minimumReleaseAgeExclude`
  entries or approve dependency build scripts (`allowBuilds`) without a reason in the pull request.
