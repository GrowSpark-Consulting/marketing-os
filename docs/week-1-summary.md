# Week 1 summary

Living document for Week 1 (Week 1 Backend Plan). Day 7 finishes it; Week 2 starts from the open
items at the bottom. Last updated: **16 Dec 2026, end of Day 3** (Developer A).

## Day 1: done

Goal (Week 1 plan, day 1): a clean monorepo where the API starts locally, talks to PostgreSQL and
Redis, and CI checks every pull request.

| Day 1 task                                                                                                                        | Status                                                                                                   | Where                          |
| --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Private repository, `main` protected                                                                                              | Repo exists. Branch protection is **not available** on our GitHub plan; the rule is written down instead | `CLAUDE.md` rule 24, D3        |
| pnpm workspace, TypeScript strict, ESLint, Prettier, `.nvmrc`, `.gitignore`, `.env.example`                                       | Done                                                                                                     | root config                    |
| `CLAUDE.md`, plan PDFs in `docs/`, decisions D1–D7                                                                                | Done (plus D8, D9)                                                                                       | `CLAUDE.md`, `docs/decisions/` |
| `infra/docker-compose.yml`, `CREATE EXTENSION vector` works                                                                       | Done: PostgreSQL 17 + pgvector 1.0.0, Redis 7.4 `noeviction`                                             | `infra/`, `pnpm infra:check`   |
| `packages/core`: config validated with Zod, pino with redaction, error classes and format                                         | Done                                                                                                     | `packages/core`                |
| `apps/api`: Express 5, helmet, CORS allow-list, 1 MB JSON, request ID, `/health`, `/ready`, 404, error handler, graceful shutdown | Done                                                                                                     | `apps/api`                     |
| Vitest + Supertest: health, ready, unknown route                                                                                  | Done, plus integration tests against real PostgreSQL and Redis                                           | `*.test.ts`                    |
| GitHub Actions CI: install, lint, type-check, test (PostgreSQL + Redis services), build                                           | Done (also format check)                                                                                 | `.github/workflows/ci.yml`     |
| Sentry: DSN through config (optional)                                                                                             | Wired; the Sentry **project** is a TODO                                                                  | `apps/api/src/infra/sentry.ts` |

Also done on Day 1 (DEV-A plan, day 1): split contracts folders (`packages/contracts/src/shared`
for A, `src/modules` for B), the multi-file Prisma schema folder with the `a-*` / `b-*` rule,
`docs/global-tables.md`, an empty `apps/web` for Developer B, and a local setup guide in `README.md`.

**Done when** (Week 1 plan): `pnpm dev` starts the API; `/health` and `/ready` return 200 with
Docker running; tests pass; CI is green on a pull request to `main`; `CLAUDE.md` is in the repo.

### Tests

- Unit: config (refuses to start, never prints values), logger redaction (log objects, child
  bindings, errors, HTTP headers), error classes, contracts.
- API (in-process): health, ready (200 / 503 / hanging dependency), 404, malformed JSON, 1 MB limit,
  request ID, helmet headers, CORS allow-list, no secrets in request logs, error handler + Sentry reporter.
- Integration (real services): PostgreSQL 17, pgvector type works, readiness with real PostgreSQL and
  Redis, 503 when either is unreachable, Redis `noeviction`.
- Graceful shutdown: the handler is tested directly on every OS (in-flight requests finish, clients
  close, single run, forced exit after the timeout). A real SIGINT/SIGTERM test of the API process
  runs on Linux in CI and is **skipped on Windows**, where Ctrl+C cannot be sent to a child process.

## Day 2: done

Goal (Week 1 plan, day 2): the database conventions and the tenant-scoped client that every later
table and query uses.

| Day 2 task                                                                                       | Status                                                                                                                                  | Where                                                                |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Prisma in `packages/db` (current docs for the installed version)                                 | Done: Prisma **7.10.1** (8.0 is still an RC), `prisma.config.ts`, `prisma-client` generator, `@prisma/adapter-pg`, multi-file schema    | `packages/db`, D4                                                    |
| Base columns: UUID v7 id, `created_at` / `updated_at` timestamptz                                | Done: `@default(uuid(7)) @db.Uuid` gives a native `uuid` column, ID generated by Prisma (no DB default)                                 | D6, schema guard                                                     |
| Models Business, BusinessSetting, FeatureFlag, PlatformSetting; first migration enables `vector` | Done                                                                                                                                    | `prisma/schema/a-*.prisma`, `prisma/migrations/`                     |
| `db:migrate`, `db:generate`, `db:reset` (local only)                                             | Done, plus `db:deploy`, `db:status`, `db:seed`; migrate dev, reset and seed refuse anything but localhost                               | `package.json`, `scripts/local-only.ts`                              |
| `/ready` probe on Prisma                                                                         | Done                                                                                                                                    | `packages/db/src/index.ts`                                           |
| Pooled `DATABASE_URL` (app) and `DIRECT_URL` (migrations)                                        | Done; locally both point at Docker                                                                                                      | D8                                                                   |
| Tenant-scoped client `forBusiness(businessId)` as a client extension                             | Done: scopes every operation, sets `business_id` on creates, throws on another business ID, holds in interactive and batch transactions | `packages/db/src/tenant.ts`                                          |
| Request and job context (AsyncLocalStorage); `ctx.db`                                            | Done and wired into every API request                                                                                                   | `packages/core/src/context.ts`, `apps/api/src/middleware/context.ts` |
| Schema guard                                                                                     | Done (also base columns, `business_id` first in indexes, explicit `onDelete`, composite foreign keys per D12)                           | `packages/db/src/guards.test.ts`                                     |
| Import guard; raw SQL only inside `packages/db`, filtered by business                            | Done: ESLint rule plus a repo-wide scan (covers `apps/web` and `apps/sites`); `queryRawForBusiness` helper                              | `eslint/database-guard.js`, `packages/db/src/raw.ts`                 |
| Row-level-security spike                                                                         | Done: works with a non-owner role and `SET LOCAL`; owner skips without `FORCE`; not enabled yet                                         | D10, `rls.spike.integration.test.ts`                                 |
| Seed: Business A and Business B                                                                  | Done                                                                                                                                    | `pnpm db:seed`, `src/seed-businesses.ts`                             |
| Tests                                                                                            | Done, see below                                                                                                                         | `packages/db/src/*.test.ts`                                          |

**Done when** (Week 1 plan): migrations apply cleanly to an empty database (CI step and a test);
all tenant-isolation tests pass; the row-level-security decision is written down (D10).

### Composite foreign keys (D12, added 16 Dec)

The tenant client scopes every query, but a plain foreign key such as `ad_sets.campaign_id →
campaigns.id` would still let a row point at another business's parent. **D12** closes that in the
database: a business-owned table that references another business-owned table uses a composite
foreign key `(business_id, parent_id)` to a composite unique `(business_id, id)` on the parent.
`SetNull` / `SetDefault` are not allowed on such a key (they would clear `business_id`).

- Rule added to `CLAUDE.md` (under rule 2) and to the schema conventions (`a-base.prisma`,
  `prisma/schema/README.md`).
- Schema guard: checks `fields: [businessId, <parentId>]`, `references: [businessId, id]`, an
  explicit `onDelete` (not SetNull / SetDefault) and the parent's `@@unique([businessId, id])`.
  Tested on a passing fixture (required, optional and self-relations; plain keys to the root and to
  global tables) and a failing fixture (one violation per model) in `src/schema-guard-fixtures/`.
  The passing fixture is a valid Prisma 7.10.1 schema.
- Migrations test: the same rule checked in the real catalog (`pg_constraint`).
- No migration today: there are no child tables yet. It applies to Developer A and Developer B from
  the first child table in Week 2.

Also decided on 16 Dec: **D11 item 5**, business-owned history tables (activity log, approvals, AI
usage, outbox events) use `ON DELETE RESTRICT` (was a proposal).

### How the tenant client behaves

- Every read, update, delete, count, aggregate and groupBy on a business-owned model gets
  `business_id = <current business>`; on Business itself, `id = <current business>`.
- Creates (also createMany, createManyAndReturn, upsert and nested creates) get `business_id` set.
  Prisma's types still require `businessId` on create, so typed code passes
  `ctx.requireBusinessId()`; the client checks it.
- Any other business ID in a filter or in data throws `TenantIsolationError` (a bug: 500 INTERNAL).
  A row of another business is simply not found (P2025), which the API turns into 404 (rule 4).
- Refused: `connect` / `connectOrCreate` / `set` in nested writes, writing the `business` relation,
  global tables, raw SQL, and creating, upserting or deleting a Business (hard delete is a job, D11).
- Unknown operations, models or nested-write keys throw: it fails closed.

### Tests (day 2)

- Tenant isolation against PostgreSQL: every operation listed in the plan, interactive and batch
  transactions (including rollback), nested writes (connect, set, connectOrCreate, nested create,
  update, upsert, delete, deleteMany), foreign IDs in OR / NOT / `in` / compound keys / include /
  `_count`, raw SQL and global tables refused. A mutation check (guard disabled) makes 41 of the 49
  isolation tests fail, so they really test the guard.
- Raw-SQL helper: refuses a query without the bound business ID and rows from another business.
- Schema guard and import guard; Prisma runtime data-model shape pinned. Composite foreign keys
  (D12) on a passing and a failing fixture, and in the migrated catalog.
- Migrations: applied to a fresh empty database, no drift, conventions checked in the catalog.
- Context: set-once business and user, `ctx.db`, concurrent requests isolated; API middleware.
- RLS spike (see D10).

## Day 3: done

Goal (Week 1 plan, day 3): a signed-in user can create a business, invite teammates and manage
roles, and every business route checks membership and permission.

| Day 3 task                                                                                     | Status                                                                                                                                 | Where                                                       |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Sign-in adapter `verifySession(token)` (provider, provider user ID, email, name, last sign-in) | Done: Clerk (`@clerk/backend` 3.39.0 `verifyToken`) and a signed test-token adapter; only `src/sign-in` may import `@clerk/*` (ESLint) | `packages/core/src/sign-in/`, D1                            |
| "Time of last login" field confirmed                                                           | Clerk's `fva` claim (minutes since last factor verification); see D1                                                                   | `clerk.ts` `lastVerifiedAt`                                 |
| Tables `users` (global), `memberships`, `invitations`                                          | Done, migration `day3_users_memberships_invitations`                                                                                   | `prisma/schema/a-identity.prisma`                           |
| Middleware `authenticate` → `requireBusiness` → `requirePermission(name)`                      | Done; non-member → 404, member without permission → 403                                                                                | `apps/api/src/auth/`                                        |
| `requireRecentLogin(10 minutes)`                                                               | Done: 403 `FORBIDDEN`, `details: { reason: "reauth_required", maxAgeMinutes: 10 }`                                                     | `require-recent-login.ts`                                   |
| Contracts first                                                                                | Done: permission map, `/me`, business, member, invitation schemas, error reasons; all convert to JSON Schema (OpenAPI on day 7)        | `packages/contracts/src/shared/accounts.ts, permissions.ts` |
| `GET /me`, `POST /businesses`, `GET`/`PATCH /businesses/{id}`, members, invitations, accept    | Done                                                                                                                                   | `apps/api/src/routes/`                                      |
| Membership rules (one Owner minimum, Admin vs Owner, no role above your own)                   | Done, in serializable transactions (race-tested)                                                                                       | `services/membership-rules.ts`, `routes/members.ts`         |
| Invitations: 32-byte token, SHA-256 hash only, 7 days, single use, email must match            | Done                                                                                                                                   | `routes/invitations.ts`, `services/invitation-token.ts`     |
| `EmailSender`, log-only locally                                                                | Done; outside `local` it never logs the body (it holds the token)                                                                      | `packages/core/src/email.ts`                                |
| Rate limits on invitation and accept routes                                                    | Done, Redis-backed, by user and by IP, fail closed (503)                                                                               | `auth/rate-limit.ts`, `infra/rate-limit-store.ts`           |
| Error handler: P2025/P2017 → 404, P2002 → 409 (Day 2 TODO)                                     | Done, plus serialization conflicts → 409 `concurrent_change`, unreachable database → 503                                               | `middleware/errors.ts`, `packages/db/src/errors.ts`         |
| Route registry for the Day 7 isolation suite                                                   | Done: every business route is declared once with its permission; the router is built from it; the isolation suite walks it             | `routes/business-routes.ts`                                 |

**Done when** (Week 1 plan): with test tokens, user A creates a business, invites user B, B accepts,
B's role limits what B can do, and B cannot see any business they do not belong to:
`apps/api/src/routes/team-flow.e2e.test.ts`.

### Endpoints (base `/api/v1`, all need `Authorization: Bearer <session token>`)

| Method and path                                      | Who             | Notes                                                                       |
| ---------------------------------------------------- | --------------- | --------------------------------------------------------------------------- |
| `GET /me`                                            | signed in       | Profile and every business with my role                                     |
| `POST /businesses`                                   | signed in       | Business + Owner membership + default settings in one transaction           |
| `GET /businesses/{id}`                               | any member (D2) | Includes my `role`                                                          |
| `PATCH /businesses/{id}`                             | Owner, Admin    | name, timezone, currency, locale                                            |
| `GET /businesses/{id}/members`                       | any member      | Cursor pagination                                                           |
| `PATCH /businesses/{id}/members/{memberId}`          | Owner, Admin    | Role; Owner changes need a recent sign-in                                   |
| `DELETE /businesses/{id}/members/{memberId}`         | Owner, Admin    | Soft removal (`status = removed`); removing an Owner needs a recent sign-in |
| `POST /businesses/{id}/invitations`                  | Owner, Admin    | Rate-limited; inviting an Owner needs a recent sign-in                      |
| `GET /businesses/{id}/invitations`                   | any member      | `?status=pending\|accepted\|revoked\|expired`, cursor pagination            |
| `DELETE /businesses/{id}/invitations/{invitationId}` | Owner, Admin    | Cancels (sets `revoked_at`); idempotent                                     |
| `POST /invitations/accept`                           | signed in       | Body `{ token }`; rate-limited                                              |

### Decisions made on day 3 (inside the plan and D1/D2; no new decision record)

- **GET /businesses/{id} is readable by every member** (D2: "see everything in the business"); the
  Day 3 plan line said Owner and Admin. Confirmed with Nithisha on 16 Dec. PATCH stays Owner/Admin.
- **Identity store** (`packages/db/src/identity.ts`): the only raw-client code outside the tenant
  client, for what cannot run in one business's context: the global `users` table, the signed-in
  user's own businesses (filtered by their user ID), creating a business with its Owner, and
  finding an invitation's business by its ID. Everything else goes through `ctx.db`.
- **Invitation token** = `<invitation id>.<secret>`: the ID finds the row by primary key, so no
  unique index on the hash is needed (rule 2 wants `business_id` first in every index); only
  SHA-256(secret) is stored and compared in constant time. The email link puts the token in the URL
  fragment (`/invitations/accept#token=…`), which browsers do not send to servers.
- **Ownership changes need a recent sign-in:** making someone Owner, demoting or removing an Owner,
  and inviting an Owner (rule 12, "transfer ownership").
- **Removing a member is a soft delete** (`status = removed`, rule 19). Accepting a new invitation
  re-activates the same row with the new role.
- **Accept errors:** unknown ID or wrong secret → 404; used / cancelled / expired → 409 with
  `invitation_used` / `invitation_revoked` / `invitation_expired`; wrong email → 403
  `email_mismatch` (the invitation stays usable); already a member → 409 `already_member`.
- **Default settings** for a new business are data: the platform setting `business.default_settings`
  (JSON object of key → value) is copied into `business_settings` (rule 7). Empty until Day 4 adds
  the AI allowance.
- **Sign-in not configured** (no `CLERK_SECRET_KEY`, allowed only with `APP_ENV=local`): the API
  starts and sign-in routes answer 503.

### Tests (day 3)

- Every endpoint: success, invalid input, wrong role, another business's ID → 404 with no data.
- Last-Owner protection (also two Owners demoting each other at the same moment), Admin vs Owner,
  role escalation on invite, expired / reused / cancelled / wrong-email / tampered tokens,
  recent-login check, rate limits (429 with `Retry-After`).
- Route-wide isolation suite over the route registry (a mutation check with the membership test
  removed makes 11 of its tests fail).
- Sign-in adapters (Clerk through its seams, never the network; test tokens), config, email sender,
  Redis rate-limit store, serializable-transaction retry against PostgreSQL.
- Manual, optional, never in CI: `pnpm auth:clerk-check --user-id <Clerk user ID>`.

## Decisions

| #   | Decision                                                                                      | Record                                  |
| --- | --------------------------------------------------------------------------------------------- | --------------------------------------- |
| D1  | Sign-in: Clerk (wired on day 3)                                                               | `docs/decisions/D1-sign-in-provider.md` |
| D2  | Roles: Owner, Admin, Editor, Viewer                                                           | `D2-team-roles.md`                      |
| D3  | One private monorepo; merge only through PRs with green CI (no branch protection on our plan) | `D3-repository.md`                      |
| D4  | Versions: Node 24, pnpm 11, TypeScript 6.0, Express 5, Zod 4, PostgreSQL 17, Redis 7          | `D4-versions.md`                        |
| D5  | Business ID in the URL, checked against membership                                            | `D5-business-in-url.md`                 |
| D6  | UUID v7 (implemented on day 2)                                                                | `D6-id-format.md`                       |
| D7  | Environments: local, staging, production                                                      | `D7-environments.md`                    |
| D8  | Database on **Supabase Postgres (Singapore)**; Redis on Render Key Value (Singapore)          | `D8-database-and-redis-hosting.md`      |
| D9  | New error code `SERVICE_UNAVAILABLE` (503) for dependency outages                             | `D9-service-unavailable-error-code.md`  |
| D10 | Row-level security: spike result; not enabled yet, tenant client mandatory                    | `D10-row-level-security.md`             |
| D11 | Foreign-key delete rule per table, RESTRICT for history; hard delete is an explicit job       | `D11-delete-rules.md`                   |
| D12 | Composite foreign keys `(business_id, parent_id)` between business-owned tables               | `D12-composite-foreign-keys.md`         |

## Version pins and why

| Package            | Pinned                | Why                                                                             |
| ------------------ | --------------------- | ------------------------------------------------------------------------------- |
| TypeScript         | `~6.0.3` (7.0 exists) | typescript-eslint supports only TypeScript `<6.1`                               |
| typescript-eslint  | `~8.75.0`             | 8.76.0 was under pnpm's one-day minimum release age                             |
| ioredis            | `~6.1.1`              | 6.2.0 was under the minimum release age                                         |
| Vite (Vitest peer) | `~8.4.3`              | 8.4.4 was under the minimum release age                                         |
| `@types/node`      | `^24`                 | matches Node 24 LTS                                                             |
| Prisma             | `~7.10.1`             | `prisma` `latest` tag is 8.0.0-rc.43 (not stable)                               |
| `@clerk/backend`   | `~3.39.0`             | 3.39.1 (and `@clerk/shared` 4.54.0) were under the minimum release age on day 3 |

pnpm installs only versions at least one day old (`minimumReleaseAge: 1440`); pin an older version
instead of adding exclusions. Build scripts allowed: `esbuild` (tsx and Vite) and `@prisma/engines`
(downloads the schema engine for `prisma migrate`); `prisma` (preinstall Node check) is denied.

## Local ports

PostgreSQL **5434** and Redis **6380** on 127.0.0.1. On the Day 1 machine, 5432 (native PostgreSQL),
5433 (the GrowSpark CRM container) and 6379 (Memurai) were already in use.

## Open items and TODOs

| Item                                                                                                                                                        | Needs                      | Owner           | When                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | --------------- | ------------------- |
| Render account; `infra/render.yaml` Blueprint (API, worker, Key Value with `noeviction`, **no database**)                                                   | Render account (Singapore) | A               | Day 7               |
| Vercel projects (web app, customer sites)                                                                                                                   | Vercel Pro account         | B               | Day 7 / Week 2      |
| Sentry project and DSNs (API and worker), alert rules                                                                                                       | Sentry account             | A               | Before day 7        |
| Supabase staging project (Singapore): enable `vector` (check the `extensions` schema vs our `CREATE EXTENSION`), PITR for production                        | Supabase account           | A               | Day 7 (staging)     |
| Supabase connection strings: confirm the transaction pooler (6543) with `@prisma/adapter-pg` (`pgbouncer=true`?), and `SET LOCAL` through it (D8)           | Supabase account           | A               | Before staging      |
| RLS: check the role Prisma uses on Supabase (owner? `BYPASSRLS`?), then enable RLS or keep the tenant client only (D10)                                     | Supabase account           | A               | Before staging      |
| `trust proxy` for Render's load balancer (rate limits key on `req.ip`), general rate limiting, `pnpm audit`, secret scanner (gitleaks) in CI                | —                          | A               | Day 7 security pass |
| V1 plan update: sections 4.1 and 4.2 still say Render Postgres (D8); error codes now include `SERVICE_UNAVAILABLE` (D9)                                     | Plan owner                 | Raja / Nithisha | This week           |
| Redis client for BullMQ (ioredis or node-redis; BullMQ 6 accepts both)                                                                                      | —                          | A               | Day 5               |
| Clerk keys in local `.env`; Clerk Dashboard: email + Google only, email verification on, reverification window 10 minutes; run `pnpm auth:clerk-check`      | Clerk Development instance | Nithisha        | Day 3/4             |
| Invitation emails through the outbox (day 5) and Resend (when the account is ready); today a failed send leaves a pending invitation (cancel and re-invite) | Resend account             | A               | Day 5 / later       |
| `Idempotency-Key` on `POST /businesses` and `POST /invitations` (table `idempotency_keys`)                                                                  | —                          | A               | Day 6               |
| Activity log entries for business, member and invitation changes (rule 18)                                                                                  | —                          | A               | Day 6               |
| Index for "my businesses" (`memberships.user_id`): not added, because rule 2 wants `business_id` first in every index; fine at current scale                | Decision if it gets slow   | A               | Later               |
| Move to Prisma 8 when it is stable                                                                                                                          | —                          | A               | Later               |
| Move to TypeScript 7 when typescript-eslint supports it                                                                                                     | —                          | A               | Later               |
