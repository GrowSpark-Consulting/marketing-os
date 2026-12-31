# marketing-os

Marketing OS monorepo: Express 5 API, background worker (from day 5), shared packages and the
Next.js web app (`apps/web`, Developer B). Rules for every change are in [CLAUDE.md](CLAUDE.md);
decisions are in [docs/decisions/](docs/decisions/README.md).

## Local setup (Windows, macOS or Linux)

Requirements: Node.js 24 LTS, pnpm 11, Docker Desktop (running).

```sh
node -v                # must be 24
pnpm install
cp .env.example .env   # PowerShell: Copy-Item .env.example .env
pnpm vault:keygen      # adds a local vault master key to .env (never printed; D13)
pnpm infra:up          # PostgreSQL 17 + pgvector on 5434, Redis 7 on 6380
pnpm infra:check       # confirms CREATE EXTENSION vector works
pnpm db:migrate        # applies Prisma migrations to the local database
pnpm db:seed           # creates Business A and Business B (test businesses)
pnpm dev               # API on http://localhost:4000
```

Check it:

- `GET http://localhost:4000/api/v1/health` → `200 {"status":"ok"}`
- `GET http://localhost:4000/api/v1/ready` → `200` when PostgreSQL and Redis are reachable, `503` otherwise

Sign-in (Clerk, D1): paste the Development instance's `CLERK_SECRET_KEY` and
`CLERK_PUBLISHABLE_KEY` into your own `.env` (never commit them). Without them the API still starts,
and sign-in routes (`/me`, `/businesses`, `/invitations`) answer `503`. Optional manual check
against the real Clerk instance (never run in CI): `pnpm auth:clerk-check --user-id <Clerk user ID>`.
A session created this way has no browser origin (`azp`), so the check expects the API to refuse it
and verifies the rest separately; for the full check, set `CLERK_CHECK_TOKEN` to a session token
from the web app.

## Tests

`pnpm test` runs unit tests and integration tests. The integration tests use the real PostgreSQL and
Redis, so **Docker must be running** (`pnpm infra:up`); they read `DATABASE_URL` and `REDIS_URL` from
`.env`. Packages are tested one after another, because their integration tests share the database.
What a test file creates (businesses, users, files) is deleted when it is done, whatever way it was made; a run that leaves a
business behind fails (`packages/db/src/test-cleanup`). A new package with database tests adds the same lines to its
`vitest.config.ts`.
CI runs the same tests against service containers. The real-signal shutdown test is skipped
on Windows (see `docs/week-1-summary.md`).

## Everyday commands

| Command                                | What it does                                                          |
| -------------------------------------- | --------------------------------------------------------------------- |
| `pnpm dev`                             | API in watch mode (reloads on changes in packages/)                   |
| `pnpm check`                           | Lint, format check, type-check and tests                              |
| `pnpm test`                            | Tests in every package                                                |
| `pnpm build`                           | Compile every package to `dist/`                                      |
| `pnpm format`                          | Format with Prettier                                                  |
| `pnpm infra:down`                      | Stop the Docker services (data is kept in volumes)                    |
| `pnpm db:migrate`                      | Create and apply migrations (local only: `prisma migrate dev`)        |
| `pnpm db:deploy`                       | Apply pending migrations (CI, staging, production)                    |
| `pnpm db:generate`                     | Regenerate the Prisma Client (also runs on install)                   |
| `pnpm db:reset`                        | Drop and recreate the local database (refuses anything but localhost) |
| `pnpm db:seed`                         | Create Business A and Business B (local only)                         |
| `pnpm db:status`                       | Show which migrations are applied                                     |
| `pnpm auth:clerk-check --user-id <id>` | Manual check of Clerk sign-in (local, needs Clerk keys)               |
| `pnpm vault:keygen [--new-version]`    | Add a vault master key to the local `.env` (never printed)            |
| `pnpm vault:rotate`                    | Re-wrap every data key with the active master key version (D13)       |

## Layout

```
apps/api            Express 5 REST API (Dev A)
apps/web            Next.js app (Dev B)
packages/contracts  Zod schemas: src/shared (Dev A), src/modules (Dev B)
packages/core       Config, logger, errors, request context, sign-in adapter, email sender
packages/db         Prisma schema (a-*.prisma: Dev A, b-*.prisma: Dev B), migrations, tenant client
packages/vault      Encrypted secrets vault (connected-account tokens), keygen and rotation scripts
infra/              docker-compose.yml for local PostgreSQL and Redis
docs/               Plans, decisions, global tables
```

API conventions (base path, auth header, error and list formats) are in [CLAUDE.md](CLAUDE.md#api-conventions-frontend-builds-against-these).
