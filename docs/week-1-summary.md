# Week 1 summary

Living document for Week 1 (Week 1 Backend Plan). Day 7 finishes it; Week 2 starts from the open
items at the bottom. Last updated: **15 Dec 2026, end of Day 1** (Developer A).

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

## Version pins and why

| Package            | Pinned                | Why                                                 |
| ------------------ | --------------------- | --------------------------------------------------- |
| TypeScript         | `~6.0.3` (7.0 exists) | typescript-eslint supports only TypeScript `<6.1`   |
| typescript-eslint  | `~8.75.0`             | 8.76.0 was under pnpm's one-day minimum release age |
| ioredis            | `~6.1.1`              | 6.2.0 was under the minimum release age             |
| Vite (Vitest peer) | `~8.4.3`              | 8.4.4 was under the minimum release age             |
| `@types/node`      | `^24`                 | matches Node 24 LTS                                 |

pnpm installs only versions at least one day old (`minimumReleaseAge: 1440`); pin an older version
instead of adding exclusions. Build scripts allowed: `esbuild` only (tsx and Vite).

## Local ports

PostgreSQL **5434** and Redis **6380** on 127.0.0.1. On the Day 1 machine, 5432 (native PostgreSQL),
5433 (the GrowSpark CRM container) and 6379 (Memurai) were already in use.

## Open items and TODOs

| Item                                                                                                                         | Needs                      | Owner           | When                                        |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------- | --------------- | ------------------------------------------- |
| Render account; `infra/render.yaml` Blueprint (API, worker, Key Value with `noeviction`, **no database**)                    | Render account (Singapore) | A               | Day 7                                       |
| Vercel projects (web app, customer sites)                                                                                    | Vercel Pro account         | B               | Day 7 / Week 2                              |
| Sentry project and DSNs (API and worker), alert rules                                                                        | Sentry account             | A               | Before day 7                                |
| Supabase staging project (Singapore): enable `vector`, connection strings (pooled vs direct for Prisma), PITR for production | Supabase account           | A               | Day 2 (connection strings), Day 7 (staging) |
| Row-level-security spike against Supabase's database role                                                                    | Supabase staging           | A               | Day 2                                       |
| `trust proxy` for Render's load balancer, Redis-backed rate limiting, `pnpm audit`, secret scanner (gitleaks) in CI          | —                          | A               | Day 7 security pass                         |
| Schema guard (day 2): `businesses` is the tenant root and has no `business_id`; the guard needs an explicit exception        | —                          | A               | Day 2                                       |
| V1 plan update: sections 4.1 and 4.2 still say Render Postgres (D8); error codes now include `SERVICE_UNAVAILABLE` (D9)      | Plan owner                 | Raja / Nithisha | This week                                   |
| Redis client for BullMQ (ioredis or node-redis; BullMQ 6 accepts both)                                                       | —                          | A               | Day 5                                       |
| Move to TypeScript 7 when typescript-eslint supports it                                                                      | —                          | A               | Later                                       |
