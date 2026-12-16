# D8: Database and Redis hosting

**Status:** Decided, 15 Dec 2026. **Overrides:** V1 plan section 4.2 and Week 1 plan days 1, 2 and 7,
which say Render Postgres.

## Decision

|                          | Local                           | Staging and production                                    |
| ------------------------ | ------------------------------- | --------------------------------------------------------- |
| PostgreSQL 17 + pgvector | Docker `pgvector/pgvector:pg17` | **Supabase Postgres, Singapore region**                   |
| Redis 7 (`noeviction`)   | Docker `redis:7`                | **Render Key Value, Singapore** (unchanged from the plan) |

Only the database host changed. The API and worker still run on Render in Singapore; Redis stays on
Render Key Value as the plan says.

## How we use Supabase

- **As plain PostgreSQL only.** Prisma connects with a normal connection string.
- We do **not** use Supabase Auth (sign-in is Clerk, D1), the Supabase client library, or row-level
  security called from the browser. The browser never talks to the database.
- Tenant isolation stays in our API: the tenant-scoped Prisma client (`ctx.db`) and the isolation test suite.

## Connection strings (day 2, Prisma 7.10)

Prisma 7 removed `directUrl` from the schema. The setup is:

| Variable       | Used by                                                          | Local / CI | Supabase (when the project exists)                                       |
| -------------- | ---------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------ |
| `DATABASE_URL` | API and worker, through the `@prisma/adapter-pg` driver adapter  | Docker     | Pooled connection (Supavisor transaction pooler, port 6543)              |
| `DIRECT_URL`   | Prisma CLI (`migrate deploy`, `migrate dev`), `prisma.config.ts` | Docker     | Direct connection (`db.<ref>.supabase.co:5432`) or session pooler (5432) |

`prisma.config.ts` sets `datasource.url` from `DIRECT_URL` only; there is no fallback to the
pooled URL, so a missing `DIRECT_URL` fails loudly instead of migrating through the pooler.
`DIRECT_URL` is read only by the Prisma CLI, not by the app config.

**TODOs when the Supabase project exists:**

- **Transaction pooler and `pgbouncer=true`:** the Prisma 7 Supabase guide was not available
  (404) and the older page predates driver adapters. `@prisma/adapter-pg` does not cache prepared
  statements unless a `statementNameGenerator` is set, which is what a transaction pooler needs,
  but confirm against Supabase with a real query load before staging goes live. Also check how
  `SET LOCAL` (RLS, D10) behaves through the transaction pooler.
- **`vector` extension schema:** the first migration runs `CREATE EXTENSION IF NOT EXISTS vector`,
  which installs into `public`. Supabase installs extensions into the `extensions` schema by
  convention; re-check this statement (and whether the extension must be enabled from the dashboard
  first) before the first `migrate deploy` to Supabase.
- **Database role:** re-check the row-level-security result (D10) with the role Prisma uses on Supabase.

## Consequences and follow-ups

- **Day 2:** check the current Prisma and Supabase docs for connection strings. Supabase offers pooled
  and direct connections; Prisma migrations may need a direct URL. Record the result here.
- **Day 2 row-level-security spike:** test PostgreSQL RLS (server-side, `SET` per transaction) with
  the database role Prisma uses on Supabase, instead of Render's database user. Whatever the result,
  the tenant-scoped client stays mandatory.
- **Day 7:** the Render Blueprint (`infra/render.yaml`) declares the API, the worker and Key Value,
  but **no database**. `DATABASE_URL` is a secret set in the Render dashboard. Confirm the `vector`
  extension is enabled on the Supabase project.
- **Backups:** confirm Supabase point-in-time recovery for production (the plan requires PITR).
- **V1 plan:** sections 4.2 (tech stack, hosting plan) and 4.1 still say Render Postgres; the plan
  owner should update them. Tracked in `docs/week-1-summary.md`.
