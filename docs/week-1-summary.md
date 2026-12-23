# Week 1 summary

Living document for Week 1 (Week 1 Backend Plan). Day 7 finishes it; Week 2 starts from the open
items at the bottom. Last updated: **17 Dec 2026, Day 7 (security pass, staging files; deploy pending: Render card)** (Developer A).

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

## Day 4: done (vault on day 4, AI part on day 5)

Goal (Week 1 plan, day 4, with the 14 Dec changes): the vault that stores Meta, Google, LinkedIn and
WhatsApp tokens from week 2; our OpenAI key in the environment; AI credits and allowance. Clients add
no AI key, so there are **no AI-key settings, endpoints, key tests or health checks**. This session
built the vault part (decision **D13**); the AI part was built on day 5 (decision **D14**, below).

| Day 4 task                                                                                    | Status                                                                                                                                       | Where                                                      |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Master keys `VAULT_MASTER_KEYS` (versioned) and `VAULT_ACTIVE_KEY_VERSION`, environment only  | Done: validated by the Zod config (exact 32 bytes, canonical base64, versions); the API refuses to start without them; never printed         | `packages/core/src/vault-keys.ts`, `config.ts`             |
| `packages/vault`, Node crypto only: data key per secret, AES-256-GCM, 12-byte IV, wrapped key | Done; AAD = business ID + secret ID + kind (the wrap also binds the key version); 16-byte tags enforced                                      | `packages/vault/src/envelope.ts`, D13                      |
| Local key helper                                                                              | Done: `pnpm vault:keygen` (adds v1 if missing; `--new-version` for rotation); never prints or overwrites a key                               | `packages/vault/scripts/keygen.ts`                         |
| Rotation script                                                                               | Done: `pnpm vault:rotate` re-wraps data keys only, conditional updates, restartable; old versions decrypt until it finishes                  | `packages/vault/src/rotation.ts`, `scripts/rotate.ts`      |
| `secrets` table with Prisma omit                                                              | Done, migration `day4_secrets`; global omit on the four encrypted columns; database CHECKs on key material                                   | `prisma/schema/a-vault.prisma`, `src/client.ts`            |
| Only packages/vault reads the encrypted columns                                               | Done: sealed in the tenant client (any path), `@marketing-os/db/vault-store` importable by packages/vault only (ESLint + import guard)       | `src/tenant.ts`, `src/vault-store.ts`, `eslint/`           |
| Vault functions for later modules                                                             | Done: `put`, `get`, `rotate`, `revoke` (crypto-shredding), `markStatus`, `describe`, `list`; no HTTP endpoints                               | `packages/vault/src/vault.ts`                              |
| Owner + recent sign-in for connected-account changes (rule 12)                                | Done: `CONNECTED_ACCOUNT_CHANGE` for Week 2 routes; the registry refuses a `business.owner` route without `recentLogin`; the vault re-checks | `apps/api/src/auth/connected-account-change.ts`, CLAUDE.md |
| Leak tests (real-looking Meta, OpenAI, Google tokens): no response, log line or Sentry event  | Done; value-shaped redaction added to the logger, request logs and Sentry `beforeSend`                                                       | `apps/api/src/secrets.leak.integration.test.ts`            |
| Activity entry and Owner email on every secret add, replace, delete                           | Hook ready (`onChange`, no value); wiring on day 5 (outbox, email) and day 6 (activity log)                                                  | `vault.ts`                                                 |
| Platform OpenAI key, `ai_usage`, `ai_feature_tiers`, allowance, usage and estimate endpoints  | Done on day 5 (D14)                                                                                                                          | Day 5 section                                              |

**Done when** (vault part of the plan): the vault passes its unit and leak tests: yes.

### Decisions made on day 4 (D13)

- **Envelope format**: AES-256-GCM for the value and for wrapping the data key; `wrapped_key` = wrap
  IV ‖ encrypted key ‖ tag (60 bytes). The wrap's AAD includes the master key version, so changing
  `key_version` in the table is detected.
- **One secret per business + kind + external reference** (`external_ref` required). Storing it again
  replaces the value with a new data key and keeps the ID.
- **`kind` is a PostgreSQL enum** (`meta`, `meta_page`, `google`, `linkedin`, `whatsapp`); a new kind is
  an additive migration. **`provider` is text** (lower-case), so WhatsApp providers other than Meta fit.
- **Revoke erases the key material** (crypto-shredding); the row stays with `status = revoked`.
  Encrypted columns are therefore nullable, with database CHECKs: complete while not revoked,
  NULL once revoked.
- **The whole Secret model is sealed** from `ctx.db` (not only the encrypted columns); metadata is
  read through `vault.describe` / `vault.list`.
- **Who may change secrets**: an Owner with a recent sign-in in this request, or the system actor;
  never the AI. Any actor in the business's context may `get` a token to use it.
- **Business scope comes from the context** (like `ctx.db`), never from a parameter.
- **`last_four`** only when the caller asks, and only for long printable-ASCII values.
- **CI** generates a throwaway vault key in each run; no key is in the repository.

### Tests (day 4)

- Envelope: round trip, sizes, fresh IV and data key, Unicode and maximum size; tampered ciphertext,
  IV, tag, every part of the wrapped key, truncated tags, swapped parts; wrong business, secret ID or
  kind; wrong master key; changed key version; errors without values.
- Keys and config: every malformed form refused without printing it; missing keys stop startup;
  keyring never serialises key material.
- Keygen: adds v1 / next version, keeps other lines and CRLF, never overwrites a malformed key.
- Rotation: in memory and against PostgreSQL (two businesses): v1 still decrypts during rotation,
  ciphertexts untouched, v1 removable afterwards, concurrent changes skipped, failures reported.
- Database: global omit (also through `include`), CHECK constraints, sealed model on every tenant
  client path, store scoping, conditional re-wrap.
- Vault API: put / get / rotate / revoke / markStatus / list, concurrent puts, validation, change
  events without values, permissions (Owner without recent sign-in, Admin, Editor, Viewer, AI), another
  business → NOT_FOUND, ciphertext copied to another row, business or kind fails.
- Isolation suite for the secrets table (Day 2 style, byte-for-byte snapshot of Business B). A mutation
  check (store without tenant scoping) makes 7 of its 12 tests fail.
- Leak tests through the API middleware and Sentry. A mutation check (value scrubbing off) makes them fail.
- Route registry: a `business.owner` route without `recentLogin` is refused.

## Day 5: done (jobs, outbox, AI layer and metering)

Goal (Week 1 plan, day 5, and the AI part of day 4, with the 14 Dec changes): reliable background jobs
that always run inside one business, and one AI layer with AI usage metered per business. Decision
**D14**. We pay for AI with our own OpenAI account; there is no key yet, so everything runs on the fake
provider and switches to OpenAI as soon as `OPENAI_API_KEY` is set.

| Day 5 task                                                                                  | Status                                                                                                                               | Where                                         |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| BullMQ queues `default` and `ai`                                                            | Done (BullMQ 6.7, ioredis 6.1)                                                                                                       | `packages/queue/src/queues.ts`                |
| `defineJob`: Zod payload, business missing/suspended refused, job context, logs, Sentry     | Done; refusals and 4xx are final, outages retried; Redis stores error codes only                                                     | `packages/queue/src/define-job.ts`            |
| businessId + correlationId in every payload; deterministic IDs; 5 retries; keep failed jobs | Done; backoff exponential 2 s; failed kept 30 days, completed 1 day                                                                  | `job-type.ts`, `queues.ts`                    |
| Outbox in the same transaction; relay every 1 s marks rows sent                             | Done; rows wait while Redis is down; the relay is the one cross-business read (`@marketing-os/db/outbox-relay`)                      | `packages/queue/src/outbox.ts`, `relay.ts`    |
| Day 3 invitation emails through the outbox                                                  | Done; the token is minted when the email is sent (D14), never stored or logged                                                       | `packages/queue/src/jobs/invitation-email.ts` |
| Log-only email sender only with `APP_ENV=local`                                             | Done: config and sender both refuse it elsewhere                                                                                     | `packages/core/src/config.ts`, `email.ts`     |
| `pnpm dev` starts the API and the worker                                                    | Done                                                                                                                                 | root `package.json`, `apps/worker`            |
| One AI interface: `generateText`, `generateImage`, `embed`, `transcribe` by task name       | Done; official OpenAI SDK (timeout 60 s, 2 retries, SDK logs off); fake provider for local and tests                                 | `packages/ai`                                 |
| `ai_model_defaults`, `ai_feature_tiers` (global), `ai_usage` (business)                     | Done, migrations `day5_ai_usage_and_tiers` and `day5_ai_reference_data` (13 tasks, model IDs from OpenAI's page, prices, allowance)  | `prisma/schema/a-ai.prisma`                   |
| Model → allowance → SDK call → usage and cost; metadata-only logs                           | Done; cost in micro-USD (D14), credits per unit                                                                                      | `packages/ai/src/ai.ts`                       |
| Credits, warning at 80 %, heavy blocked at 100 %, lead replies keep running                 | Done (402 `AI_ALLOWANCE_REACHED`); heavy tasks also need confirmation (428 `AI_CONFIRM_REQUIRED`) unless the member muted the notice | `ai.ts`, contracts `shared/ai.ts`             |
| Rate limit or outage → 503 and retry; invalid key → alert us and stop AI jobs               | Done: AI paused (`ai.paused`), `ai` queue paused, Sentry `alert=ai_account`; `pnpm ai:resume`                                        | `ai.ts`, `apps/worker/scripts/ai-resume.ts`   |
| `POST …/ai/test` (Owner, Admin) → jobId; `GET …/jobs/{jobId}` scoped to the business        | Done (202; another business's job → 404)                                                                                             | `apps/api/src/routes/ai.ts`, `jobs.ts`        |
| Usage and estimate endpoints (+ "don't remind me", Dev B's request on PR #10)               | Done: `GET ai/usage`, `POST ai/estimate`, `GET/PUT/DELETE ai/reminders`; schemas in `packages/contracts/src/shared/ai.ts`            | `apps/api/src/routes/ai.ts`                   |
| Quality-test script (V1 plan 4.3)                                                           | Done: `pnpm ai:quality-test`; skips cleanly without a key; writes `docs/ai-quality/` for Raja                                        | `packages/ai/scripts/quality-test.ts`         |

**Done when**: a job queued by the API runs in the worker inside its business, survives Redis outages
through the outbox, and an AI call is metered in credits per business: yes (tests below; real OpenAI
calls wait for the key).

### Decisions made on day 5 (D14)

- Cost stored in **micro-USD** (integer + `USD`): an exception to rule 16, because one call costs fractions
  of a cent. **1 credit = $0.001**; light 1, medium 10, heavy 100 per unit, images 50 per image; default
  allowance **100,000 credits a month**, per-business override in business settings.
- **Invitation tokens minted at send time** by the email job; the outbox holds only the invitation ID.
- **AI pause** is deployment-wide (our account), not per business; only our team resumes it.
- "Don't remind me" is stored **per member per business per task** (`ai_notice_preferences`).
- The per-user AI rate limit is counted when work is admitted (before queueing), not again in the job.
- ESLint: only `packages/ai` may import `openai`. Lint now runs with a 4 GB heap (the OpenAI SDK types
  are large; the default 2 GB ran out).

### Tests (day 5)

- Jobs (`packages/queue`): payload validation, missing / deleted / suspended business refused without
  retry, context set (business, actor, user, correlation ID), forced failure retried with backoff then
  succeeds, 5 failures kept as failed with an error code only, deterministic IDs dedupe, unknown job,
  tampered payload, outbox rollback, outbox rows survive Redis down and run once after, relay start/stop.
- Invitation email job: token minted at send time, cancelled or accepted invitations never emailed,
  retries mint a fresh token.
- AI (`packages/ai`, real PostgreSQL, fake provider): usage row per call (model from data, tokens, cost,
  credits, job and correlation ID), images per image, business model override, wrong-function and unknown
  tasks refused, no prompt or output in logs, heavy blocked at 100 % while lead replies and medium tasks
  run, usage card (levels, by feature, by day with zeros, new business), estimate and notice, "don't
  remind me", per-user rate limit, outage → 503 without pause, invalid key → pause + alert + no usage +
  nothing reaches the provider for any business, isolation of `ai_usage` between businesses. Unit tests:
  month in the business timezone (also DST), cost maths, OpenAI error mapping, provider choice.
- Worker: the `ai.test` job end to end through Redis (usage with job ID), retry after an outage, invalid
  key pauses the `ai` queue and `ai:resume` lets the job finish, failed job shows an error code only.
- API: usage, estimate, reminders, AI test and job routes: success, invalid input, wrong role, another
  business → 404, paused → 503 `ai_paused`, no tokens / models / cost in responses; the route-wide
  isolation suite covers all new routes (including another business's job ID).

## Day 6: done (activity log, action gateway, approvals, notifications, idempotency)

Goal (Week 1 plan, day 6): the single path every important action will take from Week 2: checked,
approved when needed (V1 plan 9.7), queued and logged. Decisions **D15** (idempotency) and **D16**
(gateway and approvals). New package `packages/gateway` (Dev A).

| Day 6 task                                                                                     | Status                                                                                                                                            | Where                                                             |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `recordActivity(action, entity, reason, metadata)`, actor from the context                     | Done; an AI entry needs a reason (CHECK)                                                                                                          | `packages/core/src/activity.ts`                                   |
| Trigger blocks UPDATE and DELETE on `activity_log`                                             | Done: UPDATE, DELETE and TRUNCATE, raw SQL included; the tenant client refuses them too (`APPEND_ONLY_MODELS`)                                    | migration `day6_activity_log`                                     |
| Entries for days 3–5                                                                           | Done: business created/updated, member invited/role changed/removed, invitation accepted/revoked, secret changes, AI allowance 80/100 %, AI pause | routes, `packages/gateway/src/events.ts`                          |
| `GET …/activity` with paging and filters, all roles                                            | Done: `actorType`, `action`, `entityType` + `entityId`, `from` (inclusive) / `to` (exclusive)                                                     | `apps/api/src/routes/activity.ts`, contracts `shared/activity.ts` |
| `gateway.execute`: permission → autonomy → limits → consent → approval or queue → log          | Done (D16); refusals logged as `action.refused`; AI without a reason refused                                                                      | `packages/gateway/src/gateway.ts`, `policy.ts`                    |
| Action registry: `test.ai_generation`, fake `test.broadcast`                                   | Done; `POST …/ai/test` now goes through the gateway; `POST …/actions` runs either                                                                 | `packages/gateway/src/test-actions.ts`                            |
| Approvals API: list (pending first), view, approve, reject with a note; re-check; double click | Done; conditional update from `pending`, job `action-<approvalId>`; cancel by requester, Owner or Admin                                           | `packages/gateway/src/approvals.ts`, `routes/approvals.ts`        |
| Expiry job                                                                                     | Done: delayed job through the outbox (`outbox_events.run_at` → BullMQ `delay`); approve refuses expired approvals too                             | `packages/gateway/src/jobs/approval-expire.ts`                    |
| Notifications: list, unread count, mark one / all read                                         | Done; for approval requests and decisions, AI allowance 80 % / 100 % (once a month), AI paused; links are in-app paths only (CHECK)               | `packages/gateway/src/notifications.ts`                           |
| Optional email alert that only links into the app                                              | Done: `approvals_pending` to Owners and Admins (setting `notifications.email_alerts`), vault changes to Owners                                    | `packages/gateway/src/jobs/email-alert.ts`                        |
| `Idempotency-Key`: stored response 24 h, different body → CONFLICT                             | Done (D15): business and user stores, 2xx only, 409 `idempotency_key_reused` / `idempotency_request_in_progress`                                  | `packages/db/src/idempotency.ts`, `middleware/idempotency.ts`     |

**Done when**: an Editor's fake broadcast becomes a pending approval; an Admin approves it and the job
runs exactly once, even with two approve clicks; a Viewer cannot approve; an AI action without a
reason is refused; every step appears in the activity log; editing a log row is blocked by the
database: yes, each one is a test (below).

### Decisions made on day 6 (D15, D16)

- **D15 Idempotency:** keys per business and user in `idempotency_keys`; the user routes that run
  before a business exists use the new global table `user_idempotency_keys`. Only 2xx stored, 24 h.
- **D16 Gateway:** Owner and Admin actions are self-approved; the AI's and Editors' approval-class
  actions wait for approval. Manual and Assist → approval; Autopilot only within
  `gateway.autopilot_limits` (not set → like Assist). Expiry 72 h, per action, overridden by
  `approvals.expiry_hours`. The AI never decides, never requests `business.owner` actions and must
  act for a member; the system may request approval-class actions but never runs them directly.
- Approve and reject check `approvals.decide` in the service as well as in the API route.
- Error codes stay at ten (recorded in D14): AI paused is 503 `ai_paused`, the AI rate limit is 429
  `ai_user_rate_limit` (with `retryAfterSeconds` and `Retry-After`).
- New conflict reasons are separate enums (`APPROVAL_CONFLICT_REASONS`, `IDEMPOTENCY_CONFLICT_REASONS`)
  so the web app's typed message maps keep compiling; the web app should show unknown reasons
  generically.

### Dev B's requests answered on day 6

- Approvals, notifications and activity contracts
  (`apps/web/docs/contract-requests/approvals-notifications-activity.md`): `shared/approvals.ts`,
  `shared/notifications.ts`, `shared/actions.ts`, `shared/activity.ts`, `shared/idempotency.ts`.
- AI contract: `aiRateLimitedDetailsSchema` (429); `POST ai/estimate` adds `maxUnits`, `creditsUsed`
  and `allowanceCredits` (always sent; optional in the schema until the web app's mocks include them,
  then required); an allowance of 0 reads 100 % / `reached` in both the estimate and usage.
- Review of Dev B's PRs #6–#15 (merged with green CI, no reviews): no code to fix. #13–#15 changed a
  shared doc and root config (`.gitignore`) without Dev A's review; #14 committed the frontend plan
  PDF and `apps/web/AGENTS.md` (removed in #15, still in history, no secrets). Suggested: use the
  contract types instead of display-only copies, handle unknown conflict reasons generically, note the
  invitation token's short stay in `sessionStorage` (XSS exposure).

### Tests (day 6)

- Gateway (`packages/gateway`, real PostgreSQL): the Done-when list above; Owners and Admins notified
  (in-app and email, link only); two approve clicks one after the other and at the same time queue one
  job; Viewer and Editor cannot approve; AI and system never decide; AI refused without a reason,
  without a member, for an Owner-only action; Manual, Assist, Autopilot with and without limits
  (people, spend, currency, live change, malformed setting); self-approval; system requests; expiry on
  approve and by the delayed job; expiry hours per action and by setting; reject, cancel rules;
  re-check on approve (requester lost the role, a check now refuses); pending-first paging; another
  business's approval → not found; the full activity trail.
- Activity log: trigger refuses UPDATE / DELETE / TRUNCATE (raw SQL too), CHECKs, tenant client
  refuses changes (also nested), RESTRICT on business delete; entries written by every Day 3 route;
  `GET …/activity` filters, paging, every role, 404 for another business.
- Database: approvals CHECKs, notification link and entity CHECKs, composite foreign key to the
  recipient, dedupe; both idempotency stores (claim, replay, mismatch, in progress, release, lock
  takeover, 24 h expiry, per business and per user).
- Queue: `runAt` becomes a delayed BullMQ job, caller-chosen job IDs, `deliverOutbox` waits for due rows.
- API: every new route with success, invalid input, wrong role and another business; Idempotency-Key
  replay, reuse, failed request not stored, per user, invalid key, user store on `POST /businesses`;
  the AI 429 details and `Retry-After`; the isolation suite walks real approval and notification IDs.

## Day 7: done in the repository; staging deploy pending: Render card

Goal (Week 1 plan, day 7): prove the foundation is safe, put it on staging, hand the API to the
frontend developer, check every exit criterion. Pull request #26.

| Day 7 task                                                                 | Status                                                                                                                                                                                       |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Route-wide isolation suite; CI fails on a business route without a test    | Done: walks the mounted Express routes, must equal the route registry; every `:param` needs a row of Business B; 404 bodies hold only `error`                                                |
| Security pass                                                              | Done: helmet headers, CORS allow-list from config, `Cache-Control: no-store`, rate limits per IP and per user, no stack traces outside local, `trust proxy`, `pnpm audit` and gitleaks in CI |
| `infra/render.yaml` Blueprint, Singapore                                   | Done (file): paid API with `/api/v1/health` and pre-deploy `prisma migrate deploy`, worker, Key Value `noeviction`, `sync: false` secrets. **PostgreSQL is Supabase, not Render (D8)**       |
| Deploy staging from `main`; vector, migrations, `/ready`, AI job, Sentry   | **Pending: Render card** (week of 21 Dec 2026). `pnpm db:check-hosted` checks vector, migrations and grants; Sentry after the smoke test                                                     |
| One-command deploy check: every manual step listed                         | Done: `docs/staging-runbook.md` (manual-steps table) and `infra/new-instance.md`                                                                                                             |
| Publish OpenAPI on staging, test users, walk Developer B through section 8 | OpenAPI: done in the repo (`docs/api/openapi.json`, `/api/v1/docs` locally); on staging **pending: Render card**. Test users: done in Clerk. Handoff: `docs/staging-handoff-dev-b.md`        |
| `docs/week-1-summary.md`                                                   | This section                                                                                                                                                                                 |

**Done outside the repository (17 Dec 2026, Nithisha):**

- Supabase `marketing-os-staging` (Singapore): Data API off, pgvector in `extensions`, SSL
  enforced, CA fingerprint checked against `infra/certs/supabase-root-2021-ca.crt`.
- Vercel `marketing-os-staging` deployed at **`https://marketing-os-staging-ten.vercel.app`** (the
  address without `-ten` was taken).
- Clerk Development instance: the 5 test users (`mos-…+clerk_test@example.com`, code `424242`).
- Resend: sending-access API key (no verified domain yet).

**Full-history secret scan (17 Dec 2026, repository temporarily public):** gitleaks v8.30.1 over all
76 non-merge commits on every branch (local and `origin`): **no leaks**. Without `.gitleaksignore`
it reports exactly the 20 reviewed fake test tokens listed there, and nothing else. No `.env` file
was ever committed (only the two `.env.example` files).

### Decisions made on day 7

- **D10 decided**: the tenant client stays the only tenant layer; the app connects as `postgres`;
  a migration revokes every Data API role grant (`anon`, `authenticated`, `service_role`); Data API
  off; real RLS later.
- **D8 connection strings**: `DATABASE_URL` = transaction pooler 6543 with `sslmode=verify-full` and
  the committed Supabase CA; `DIRECT_URL` = session pooler 5432; no `pgbouncer=true`.
- Fake AI provider allowed on staging until our OpenAI key exists (D14 updated); production refuses it.
- Email on staging and production must be Resend (`EMAIL_PROVIDER=resend`); log-only only on local.
- General rate limits (600 per IP, 300 per user, per minute) fail open when Redis is down; the
  invitation limits still fail closed.
- `/api/v1/docs` and `/openapi.json` are off when `APP_ENV=production`.
- New activity actions `member.added` and `business.deleted` (system, staging test data only).
- Staging cleanup is a soft delete (`deletedAt`, status `suspended`) of `[test]` businesses only.
- The worker has its own copies of the `sync: false` secrets (Render does not document copying them).
- `effect` overridden to 3.22.6 (high ReDoS advisory in Prisma 7.10.1's pinned version).
- Staging uses the **free Key Value (no persistence)**; production must use a paid one with
  persistence and `noeviction` (`infra/new-instance.md`).

### Tests (day 7)

- Isolation guard (mutation-tested with a rogue route), security headers, no stack in 500s, IP and
  user rate limits, trust proxy, Data API grant revoke against a throwaway database, Resend sender
  (2xx, 4xx final, 429/5xx retried, network error), config rules for staging, OpenAPI drift against
  the committed file, staging seed and cleanup (refuses anything but local or `--confirm staging`).

## Week 2, day 9: done (Dev A; PRs #37 and the day 9 part 2 PR)

Built (Week 2 plan day 9; D17, D18, D20):

- **`packages/storage`** (moved forward from day 12): S3-compatible client for Cloudflare R2, MinIO
  locally and in CI; every key is built from or checked against the context's business. Details in D20.
- **Safe website reader** (`@marketing-os/core/fetch`): public addresses only (the check runs inside
  the connection, so DNS rebinding cannot slip through), redirects re-checked (at most 3), robots.txt,
  10 s and 2 MB per page (also after decompression), at most 10 pages. Facts are found by pattern.
- **Brain source tables** (`a-brain.prisma`), the `brain.draft` job (AI structured output through
  `generateJson`), and the **website scan pipeline**: reader → `brain_sources` → pattern items →
  `brain.draft` → found items. The onboarding scan routes come on day 10.
- **Write with AI**: gateway action `brain.write_field`, `POST …/brain/fields/{fieldKey}/write`, the
  per-field lock, and the worker's `brain.write` writing the field's pending draft.
- **Brochures**: create (signed upload), complete, get, found items, confirm, delete; the worker's
  extract (real type from the first bytes, unpdf / mammoth, zip-bomb check) and clean-up.
- **`scheduleTask`** (packages/queue): a delayed job plus its `scheduled_tasks` row in one
  transaction; `runJob` keeps the row's status in step (rule 8). First user: the brochure clean-up.
- **Fix:** `findJob` reads a job's state before the job. This removes the flaky `ai.test`
  integration test.

### Decisions made on day 9 (approved by Nithisha; written in D17 and D20)

- Local and CI object storage is **Chainguard's MinIO build**, pinned by digest (MinIO's own images
  left Docker Hub). It runs as root, local only, bound to 127.0.0.1.
- Five Brain tables as approved (D17 day 9 notes). The model is named `BrainSourceText` (table
  `brain_sources`), because the enum `BrainSource` already exists.
- AI task rows are data, written in the migration: `brain.write` (light, 1 credit), `brain.scan` and
  `brain.extract` (medium, 10 credits), all on `gpt-6.2-sol`.
- Background Brain jobs carry `BACKGROUND_PRIORITY`, so Write with AI runs first.
- New gateway hook `inTransaction(tx, input, jobId)`, which writes rows in the transaction that
  queues the action's job.
- `jszip` is not a direct dependency: our own zip check runs before mammoth (D20).
- Scope: the scan pipeline is built today; its onboarding routes (`GET …/onboarding/scan`, confirm,
  retry, answer → scan) come on **day 10**.

### Tests (day 9)

- Reader: refused addresses (private, loopback, metadata, encoded IPs, ports, schemes), a redirect
  into a private address, DNS rebinding, and size, gzip and time limits.
- Storage against MinIO: wrong size or type, an expired link, and cross-business sign, read, copy and
  delete.
- Scan pipeline on fixture sites: drafts never overwrite accepted values; partial save after two
  invalid answers; instructions injected in page text change nothing.
- Write with AI: lock, takeover, idempotency, and the job's draft on `GET …/jobs/{jobId}`.
- Brochure reader: PDF, password PDF, scan PDF, DOCX, text, type mismatches, a zip bomb and zip limits.
- Brochure pipeline and routes end to end (MinIO).
- `scheduleTask` and its status updates.
- The `findJob` read order.
- The isolation suite covers every new route (`:brochureId`, `:fieldKey`).
- **Local set-up:** copy the `STORAGE_*` lines from `.env.example` into `.env`, then run
  `pnpm infra:up` and `pnpm storage:setup` (once). Brochure tests need MinIO running.
- The worker's Brain tests use an AI layer that ignores the global `ai.paused` setting.
  `ai-test.integration.test.ts` sets that setting while they run in parallel.

## Week 2, day 10: done (Dev A; PR #40 and the `day-10-onboarding` PR)

Built (Week 2 plan day 10; D18, D23):

- **Meta Connect contract** (PR #40): `shared/connections.ts` (status and token health, start,
  complete, disconnect, assets and selection, refresh, data-deletion status), decision D23, and the
  answers to `meta-connect-and-assets.md`. The routes and tables come on day 13.
- **Chat onboarding backend:** the 9 routes of `shared/onboarding.ts`, the `business_onboarding`
  table, answers saved into the Brain as accepted, skip, back, one follow-up per describing
  question, finish rules, and suggestions with the industry starter pack as fallback. Details in
  D18 "Day 10 implementation".
- **Website scan wired to onboarding:**
  - The website answer starts the Day 9 pipeline.
  - A new address cancels the running scan and replaces its card.
  - Retry is allowed up to 3 scans.
  - `GET …/onboarding/scan` shows the card; confirm saves it into the Brain.
- **Empty dashboard:** `GET …/dashboard/summary` (zeros, this month in the business timezone, next
  steps with permissions).
- **Fix: flaky `approvals.integration.test.ts` (409 `concurrent_change` in CI on PR #40).**
  - Cause: serializable transactions in _different_ businesses abort each other. PostgreSQL locks
    the index pages a transaction read, and UUID v7 keys made at the same moment share a page.
    `runSerializable` retried 3 times at once, so the retries collided again.
  - Fix: 8 attempts, each after a random, growing wait (full jitter, 15 ms doubling, cap 1 s).
  - Proof: a new test starts 16 invitation accepts in 16 businesses at once. It failed on every run
    before the fix and passes after it.
  - This also protects users at busy moments, such as many businesses onboarding at once.

### Decisions made on day 10 (inside D18 and D23; no new decision record)

- New light AI task `onboarding.follow_up` (1 credit), seeded as data with `onboarding.suggest`.
- A follow-up is asked for a describing answer under 6 words, once per question.
- The industry starter pack and the four fallback follow-ups are draft data in contracts (Raja).
- At most 3 scans per onboarding, new addresses included.
- Finish checks the required Brain fields, so a value confirmed from the scan card counts.
- `runSerializable` backs off between attempts (above).

### Tests (day 10)

- Onboarding and dashboard routes: success, invalid input, Viewer, and another business for every
  route. Also follow-up, skip and back, Instagram, finish, the scan lifecycle, and the
  suggestion fallbacks.
- The three day 10 end-to-end runs through the API: with a website, without one, and with AI
  paused. The worker's part of the scan is played by writing what the Day 9 jobs write; the jobs
  have their own pipeline test.
- `runSerializable` backoff (unit) and serializable contention across businesses (integration).
- The isolation suite covers every new route (`:questionId` names a question, not a row).

### Meta docs checked on 18 Dec 2026 (for day 13)

- facebook-login/facebook-login-for-business; guides/advanced/manual-flow;
  guides/access-tokens (and get-long-lived); guides/permissions/request-revoke.
- graph-api/reference/debug_token; graph-api/securing-requests; graph-api/changelog (newest
  v27.0, 4 Nov 2026).
- development/create-an-app/app-dashboard/data-deletion-callback;
  marketing-api/reference/ad-account.
- All under `https://developers.facebook.com/docs/`.
- **Not confirmed (404 that day):** the Login for Business "configurations" sub-page, the
  deauthorize-callback page and the access-token expiration page. Check them again on day 13.
- The open points for day 13 are in D23 ("Open points for day 13").

## Week 2, day 11: done (Dev A; the `day-11-contacts` PR)

Built (Week 2 plan day 11; D19, D23):

- **Meta items approved by Raja on 19 Dec** (D23 points 4 and 8 closed):
  - `instagram_basic` added (read-only).
  - The pre-connect text and the data-deletion page text are stored as data.
  - The support email is the business setting `support.email`, not hard-coded.
- **Contacts core:** 22 routes in `shared/contacts.ts`:
  - Create, edit, soft delete and restore, and search with `pg_trgm`.
  - Filters (OR within a filter, AND across them), with dates in the business timezone.
  - Tags, custom fields, lead status, notes and the timeline.
  - Duplicate flags (never merged), and consent history and recording by hand.
- **The consent check in the gateway is real:**
  - An action that messages contacts goes on with the allowed contacts only.
  - It is refused (409 `no_eligible_recipients`) only when nobody is allowed.
  - Consent is checked again on approve and in the job.
  - `consent.filterEligible` is exported for Developer B.
- **"Delete my data":** the gateway action `contacts.erase` (Owner, recent sign-in) and a worker job
  that removes the contact and everything about it, including stored idempotency responses that
  hold its IDs.
- **Idempotency clean-up:** the worker deletes expired stored responses every hour.
- **Dashboard:** the contact metrics and `hasActivity` are live.
- **Serialization failures:** contact writes run in `runSerializable`. It retries P2034, 40001 and
  40P01 with jittered backoff, and a unit test now covers 40001 and 40P01 from the driver adapter.

### Decisions made on day 11 (written in D19 "Day 11 implementation")

- **Tables and delete rules:** Restrict for contacts, consent and timeline; Cascade for tags, links,
  fields and duplicate flags.
- **Activity entries hold IDs and field names only.** The timeline holds the values, and the erase
  removes it.
- **Phones:** `libphonenumber-js/max` (full validation, not only length).
- **Consent for many recipients:** split into allowed and excluded with reasons. Only the counts are
  stored and logged.
- **The hourly clean-up is a worker timer, not a `scheduleTask` row.** Scheduled tasks belong to a
  business (rule 2), and this job covers all of them.
- **Tag rename and delete need `business.settings`.**
- **`sms` is already in the database enum;** the contract adds it in V2.

### Tests (day 11)

- Every contact route: success, invalid input, wrong role and another business (404). The isolation
  suite covers every new route.
- **Phone normalisation:** India first, invalid numbers, the business country.
- **Search:** wildcards are escaped.
- **Duplicate flagging:** includes 3 saves of the same phone at once, which make exactly one flag.
- **Gateway consent:** reasons, partial exclusion, nobody allowed (409), a withdrawal between the
  request and approve, and the check in the job.
- **Erase:** the route checks role, recent sign-in and 404. The job removes everything, keeps other
  rows and the log, logs nothing personal, and a second run does nothing.
- **Hourly clean-up** and the dashboard metrics.

## Week 2, day 12: done (Dev A; the `day-12-import-export` PR)

Built (Week 2 plan day 12, import and export parts; D24, D19, D20):

- **Contact import:** CSV and `.xlsx` up to 20 MB and 50,000 rows, uploaded straight to the private
  bucket.
  - The preview job finds the header row, shows 20 rows and suggests a mapping: header and value
    rules first, then the light AI task `contacts.import_mapping` for the rest (5 sample values per
    column at most; without AI the rules alone).
  - The import runs in batches of 500 with the Day 11 contact rules (moved to
    `packages/core/src/contacts.ts`), is resume-safe, can be cancelled, tags every contact
    `Import <date>`, and writes an error report (Row, Column, Value, Reason).
  - Match rule per import: fill empty fields (default), skip, or create and flag as duplicate.
  - Consent per channel for the whole import; never replaces an existing record.
  - No new-lead behaviour from imports (docs/events/README.md).
- **Contact export:** list filters, CSV (UTF-8 with BOM, formula guard), 15-minute links, file kept
  24 hours; Owner and Admin.
- **Clean-up** of uploads never completed (1 h), import files (7 days) and export files (24 h) as
  `scheduled_tasks` rows.
- **Docs for Developer B:** `docs/api/storage-conventions.md` (rules for the media library),
  `docs/events/README.md`, "Day 12 notes" in `docs/api/week-2-contract-answers.md`.

### Closed on day 12

- **`pg_trgm` and `btree_gin` are confirmed enabled on Supabase staging** (`extensions` schema), so the
  day 11 contacts migration can run there. Open item removed.

### Decisions made on day 12 (D24)

- **Excel reader: `read-excel-file` 9.3**, not `exceljs` (4.4.0 from 2023 fails `npm audit`: high
  GHSA-2756-j7rr-9464, moderate GHSA-w5hq-g745-h8pq) and not npm `xlsx`. Our own zip-bomb check
  runs first; formulas are never evaluated.
- **The error report holds the values** (Row, Column, Value, Reason), as asked on day 12; this
  replaces D19's "row number and reason only".
- **Statuses kept** as in the contract Developer B built against.
- **"Leads only" export stays the D19 preset** (new or contacted).
- **No event bus yet:** "events" are the contact timeline and one activity entry per import.
- **A stored key of another business gives 404** (`ownStorageKey`), not 500.

### Tests (day 12)

- Every new route: success, invalid input, wrong role, another business (404); the isolation suite
  covers them; 503 without storage.
- Files: UTF-8 BOM, UTF-16, Windows-1252, delimiters, quoted newlines, `.xlsx` with formula cells,
  zip bombs, fake extensions, password-protected Excel.
- Pipeline: AI suggestions and fallback, every match rule, resume after a crash (no duplicates),
  cancel, no lead events, error report, 50,000 rows (about 80 s locally; budget 240 s).
- Export: columns, formula guard, BOM, leads preset, clean-up.

## Week 1 status (exit criteria, Week 1 plan section 2)

**Verdict: everything that runs in the repository is done; the live staging criteria are pending:
Render card, planned for the week of 21 Dec 2026.** Week 2 starts by finishing them.

| Exit criterion                                                                                   | Status                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository with CI that blocks merges on lint, type, test or migration failures                  | ✓ CI runs all of these plus format, build, `pnpm audit` and gitleaks. "Blocks" is our rule, not GitHub's (no branch protection on our plan, D3)                       |
| Staging API, worker, PostgreSQL and Redis running on Render in Singapore from one Blueprint file | **Pending: Render card**, week of 21 Dec 2026. Blueprint ready; PostgreSQL is Supabase Singapore (D8), done and checked                                               |
| Sign-in works; a user can create a business, invite a member and change roles                    | ✓ locally and in tests (Clerk). **On staging: pending: Render card** (the web app's sign-in already works on Vercel)                                                  |
| Every business-owned table has a business ID, and the isolation suite passes for every endpoint  | ✓ schema guard test and the route-wide isolation suite                                                                                                                |
| The OpenAI key is read only from the server environment and never appears anywhere               | ✓ only `packages/ai` reads it; redaction and leak tests. Our key does not exist yet                                                                                   |
| A queued AI job runs on the worker with our key and records usage in credits per business        | ✓ with the fake provider (tests; heavy blocked over the allowance, light still runs). With our real key: when the OpenAI key exists. On staging: pending: Render card |
| Approvals, notifications and the activity log exist and are written by the action gateway        | ✓ (day 6)                                                                                                                                                             |
| OpenAPI documentation is published for the frontend developer                                    | ✓ in the repo (`docs/api/openapi.json`, generated from the contracts, CI checks drift). Staging URL `/api/v1/docs`: pending: Render card                              |

## Decisions

| #   | Decision                                                                                          | Record                                  |
| --- | ------------------------------------------------------------------------------------------------- | --------------------------------------- |
| D1  | Sign-in: Clerk (wired on day 3)                                                                   | `docs/decisions/D1-sign-in-provider.md` |
| D2  | Roles: Owner, Admin, Editor, Viewer                                                               | `D2-team-roles.md`                      |
| D3  | One private monorepo; merge only through PRs with green CI (no branch protection on our plan)     | `D3-repository.md`                      |
| D4  | Versions: Node 24, pnpm 11, TypeScript 6.0, Express 5, Zod 4, PostgreSQL 17, Redis 7              | `D4-versions.md`                        |
| D5  | Business ID in the URL, checked against membership                                                | `D5-business-in-url.md`                 |
| D6  | UUID v7 (implemented on day 2)                                                                    | `D6-id-format.md`                       |
| D7  | Environments: local, staging, production                                                          | `D7-environments.md`                    |
| D8  | Database on **Supabase Postgres (Singapore)**; Redis on Render Key Value (Singapore)              | `D8-database-and-redis-hosting.md`      |
| D9  | New error code `SERVICE_UNAVAILABLE` (503) for dependency outages                                 | `D9-service-unavailable-error-code.md`  |
| D10 | Row-level security: tenant client only, Data API grants revoked, real RLS later (decided day 7)   | `D10-row-level-security.md`             |
| D11 | Foreign-key delete rule per table, RESTRICT for history; hard delete is an explicit job           | `D11-delete-rules.md`                   |
| D12 | Composite foreign keys `(business_id, parent_id)` between business-owned tables                   | `D12-composite-foreign-keys.md`         |
| D13 | Secrets vault: envelope encryption, master keys in the environment, sealed `secrets` table        | `D13-secrets-vault.md`                  |
| D14 | Jobs and outbox; AI on our OpenAI key, credits, allowance, cost in micro-USD, pause on key errors | `D14-jobs-and-ai-metering.md`           |
| D15 | Idempotency-Key: per business and user, global table for user routes, 2xx stored 24 h             | `D15-idempotency-keys.md`               |
| D16 | Action gateway and approvals: self-approval, autonomy and limits, expiry, safe approve, AI rules  | `D16-action-gateway-and-approvals.md`   |
| D17 | Business Brain: fields, AI drafts, items, completeness, search memory (Week 2)                    | `D17-business-brain.md`                 |
| D18 | Chat onboarding, website scan, empty dashboard (wording drafts until Raja confirms)               | `D18-chat-onboarding.md`                |
| D19 | Contacts, consent, lead status, custom fields, import and export                                  | `D19-contacts.md`                       |
| D20 | File storage through `packages/storage`                                                           | `D20-file-storage.md`                   |
| D21 | Media public address                                                                              | `D21-media-public-address.md`           |
| D22 | Media library ownership (Dev B)                                                                   | `D22-media-library-ownership.md`        |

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

| Item                                                                                                                                                                                                                | Needs                        | Owner           | When                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | --------------- | ----------------------------------- |
| **Pending: Render card.** Render payment method, then deploy `infra/render.yaml` from `main` (runbook steps 2, 6–8)                                                                                                 | Render card                  | A / Nithisha    | Week of 21 Dec 2026                 |
| Vercel: web app done (`https://marketing-os-staging-ten.vercel.app`, 17 Dec); customer sites project                                                                                                                | Vercel Pro account           | B               | Week 2                              |
| Sentry project and DSN (API and worker), Sentry events from both on staging (Day 7 task), alert rules                                                                                                               | Sentry account, staging live | A               | After the smoke test                |
| Supabase **production**: Pro plan + PITR add-on (staging project done 17 Dec: Data API off, `vector` in `extensions`, SSL enforced, CA checked)                                                                     | Supabase Pro                 | A               | Before production                   |
| `DIRECT_URL` uses `sslmode=require` (encrypted, certificate not verified) for the Prisma CLI; switch to `verify-full` once the schema engine reads `sslrootcert` (D8)                                               | Prisma check                 | A               | Week 2                              |
| Real row-level security (D10: tenant client only for now; Data API grants revoked)                                                                                                                                  | Decision when we add RLS     | A               | Later (D10)                         |
| Confirm on the first Render deploy: pre-deploy sees the env vars, `clientIp` is the caller (`TRUST_PROXY_HOPS=1`), the `npx pnpm@11.10.0` build                                                                     | Render live                  | A               | Week of 21 Dec 2026                 |
| V1 plan update: sections 4.1 and 4.2 still say Render Postgres (D8); error codes now include `SERVICE_UNAVAILABLE` (D9)                                                                                             | Plan owner                   | Raja / Nithisha | This week                           |
| Clerk keys in local `.env`; Clerk Dashboard: email + Google only, email verification on, reverification window 10 minutes; run `pnpm auth:clerk-check`                                                              | Clerk Development instance   | Nithisha        | Day 3/4                             |
| Verified GrowSpark domain in Resend (staging can only email the Resend account owner from `onboarding@resend.dev`); then only `EMAIL_FROM` changes                                                                  | DNS access                   | A / Raja        | Before production                   |
| Index for "my businesses" (`memberships.user_id`): not added, because rule 2 wants `business_id` first in every index; fine at current scale                                                                        | Decision if it gets slow     | A               | Later                               |
| Move to Prisma 8 when it is stable                                                                                                                                                                                  | —                            | A               | Later                               |
| Vault keys on Render: generate the staging key at runbook step 2 (README command), API and worker; a new key per environment and client instance                                                                    | Render card                  | Nithisha        | Week of 21 Dec 2026                 |
| Move to TypeScript 7 when typescript-eslint supports it                                                                                                                                                             | —                            | A               | Later                               |
| `OPENAI_API_KEY` (our platform key) locally and on staging/production; then `pnpm ai:quality-test` and Raja's review of `docs/ai-quality/`                                                                          | OpenAI account (our billing) | Nithisha / Raja | When the key exists                 |
| Sentry alert rules for `alert=ai_account` (AI paused), `ai_configuration`, `ai_usage_not_recorded`                                                                                                                  | Sentry project               | A               | Before day 7                        |
| Daily OpenAI cost check against `ai_usage` (needs an OpenAI admin key for the usage API) and a team usage report                                                                                                    | OpenAI admin key             | A               | Week 2                              |
| Hard-delete path for `activity_log` (rule 19) when a whole business is deleted: the trigger blocks DELETE, so that job needs a controlled bypass (contact erase needs none: entries hold IDs only, D19)             | Delete-business design       | A               | Later                               |
| Approval emails: one per approval now; a digest of several later. AI paused notifies only the business whose call caused the pause                                                                                  | —                            | A               | Later                               |
| Delayed jobs (approval expiry) rely on Redis keeping them (`noeviction`, set in `render.yaml`); production Key Value must be paid with persistence                                                                  | Render Key Value             | A               | With the deploy                     |
| Outbox: partial index on unsent rows and a retention job for sent rows                                                                                                                                              | —                            | A               | When volume grows                   |
| Dev B's Playwright smoke suite signs in with a password; the staging test users sign in with email code `424242` (no password)                                                                                      | Dev B                        | B               | Week of 21 Dec 2026                 |
| Cloudflare R2 for staging (buckets, keys, `infra/r2-cors.json`; runbook section 10). Until then file routes answer 503 on staging                                                                                   | Cloudflare account           | Nithisha        | Week 2                              |
| Module 6 actions on scheduled tasks (cancel, reschedule, run now) and repeating tasks; a completed brochure's clean-up task now runs as a no-op                                                                     | Module 6 API                 | A               | Later in Week 2                     |
| **For Raja (D18):** the extra onboarding questions (city, what makes you different, phone) stay drafts until confirmed                                                                                              | Raja's confirmation          | Raja            | Before onboarding ships (days 9–10) |
| **For Raja (D18):** the wording of every onboarding question, prompt and short label (`ONBOARDING_QUESTIONS`)                                                                                                       | Raja's confirmation          | Raja            | Before onboarding ships (days 9–10) |
| **For Raja (D17, D18):** chip lists: industry, main goal, tone, languages, areas served (`CHOICE_LISTS` in `brain.ts`)                                                                                              | Raja's confirmation          | Raja            | Before onboarding ships (days 9–10) |
| **For Raja (D18):** the INR monthly ad budget ranges (`AD_BUDGET_OPTIONS`)                                                                                                                                          | Raja's confirmation          | Raja            | Before onboarding ships (days 9–10) |
| **For Raja (D18):** the industry starter pack (`ONBOARDING_STARTER_PACK`) and the fallback follow-ups (`followUpPrompt`), draft data from day 10                                                                    | Raja's confirmation          | Raja            | Before onboarding ships             |
| Run the three day 10 end-to-end flows on staging (Week 2 plan day 10 "done when"); locally they pass in `onboarding-flow.e2e.test.ts`                                                                               | Render card                  | A               | With the deploy                     |
| Meta connection open points (D23, day 13): listing shared assets, `redirect_uri`, Page tokens, deauthorise payload, token expiry setting, `a-meta.prisma` tables (`instagram_basic` and the wording: closed 19 Dec) | Meta app, Raja               | A / Raja        | Day 13                              |
| **For Raja (D19):** the consent-basis wording shown on import and on hand-recorded consent                                                                                                                          | Raja's confirmation          | Raja            | Before onboarding ships (days 9–10) |

---

## Frontend (Developer B) — Week 1 summary

Updated: **16 Dec 2026, Day 7** (Developer B, `web/week1-days5-7`). Overall Week 1 verdict: **CONDITIONAL** (frontend UI, tests, typecheck, lint, and production build pass; staging integration, Playwright smoke tests, and Day 4–6 API wiring remain blocked on Dev A's staging handoff and shared contracts).

### Screens & components finished

- **Days 1–3 (merged):** `apps/web` Next.js 16 App Router scaffold, Figma design tokens, base UI components, `/design` review page, collapsible sidebar & app shell (`AppShell`, `BusinessFrame`), Clerk `/sign-in` & `/sign-up`, `accounts` MSW mocks, typed API client (`endpoints.ts`), `/businesses/new`, business switcher, neutral no-access page, `/b/{businessId}/settings`, `/b/{businessId}/settings/team`, `/invitations/accept#token=…`.
- **Day 4 (merged, PR #10):** `AiUsageCard`, `UsageByFeature`, `UsageByDay`, `Credits`, `HeavyTaskNotice`, `AllowanceBanner` (presentation-only + `/design` demos).
- **Day 5 (merged, PR #11):** `AiWorkingState`, `AiPausedBanner`, `WriteWithAiButton`, `AiDraftBadge` (presentation-only + `/design` demos).
- **Day 6 (merged, PR #12):** `ApprovalsInbox`, `NotificationBell`, `ActivityLog` (presentation-only + `/design` demos).
- **Day 7 (local):** Security & repository audit, `apps/web/docs/day7-staging-blockers.md` (Playwright + staging handoff blockers).

### Screens moved / deferred (waiting on Dev A)

- Wiring `AiUsageCard`, `HeavyTaskNotice`, `AllowanceBanner`, `AiWorkingState`, `AiPausedBanner`, `WriteWithAiButton`, `AiDraftBadge`, and the reusable job-progress polling hook (`endpoints.ts` + `ai` MSW mocks).
- Wiring `/b/{businessId}/approvals`, `/b/{businessId}/activity`, and shell `NotificationBell` in `BusinessFrame` (`topBarEnd`) and `navigation.ts`.
- Staging integration and Playwright smoke tests (Auth, Business Creation, Team Invitation, Approvals).

### Open contract requests

- `apps/web/docs/contract-requests/ai-usage-and-estimate.md` (Day 4: `GET .../ai/usage`, `POST .../ai/estimate`, `"Don't remind me"` persistence)
- `apps/web/docs/contract-requests/ai-jobs-and-writing.md` (Day 5: AI job creation/status polling, AI write/test route, AI paused state)
- `apps/web/docs/contract-requests/approvals-notifications-activity.md` (Day 6: Approvals, Notifications, Activity Log)
- `apps/web/docs/day7-staging-blockers.md` (Day 7: staging URLs, Clerk staging keys/CORS, OpenAPI spec, staging test users & cleanup guide)
