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

### Supabase connection strings (decided day 7, 17 Dec 2026)

Checked against Supabase's current docs ("Connecting to Postgres", "Prisma", "Connection
management") and our installed `@prisma/adapter-pg` 7.10.1, `pg` 8.23.1, `pg-connection-string` 2.14.1.

| Variable       | Supabase connection                                                  | Why                                                                                                                                                                                                                                   |
| -------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL` | **Transaction pooler**, port **6543**, user `postgres.<project-ref>` | Shares a small number of server connections between the API and worker pools. Safe for us: `adapter-pg` sends unnamed statements (no prepared-statement cache unless a `statementNameGenerator` is set), and we keep no session state |
| `DIRECT_URL`   | **Session pooler**, port **5432** on the pooler host, same user      | Migrations need a session. The direct host `db.<ref>.supabase.co` is **IPv6 only** without the paid IPv4 add-on, and Render connects over IPv4; the shared pooler is IPv4 on every plan                                               |

- **No `pgbouncer=true`.** It is a flag for Prisma's old Rust query engine; with the `adapter-pg`
  driver adapter the statements are already unnamed, so it does nothing (Supabase's own Prisma guide
  still shows it for the old engine).
- **TLS, app (`DATABASE_URL`)**: `sslmode=verify-full&sslrootcert=<path to infra/certs/supabase-root-2021-ca.crt>`.
  `pg-connection-string` 2.x treats `sslmode=require` as `verify-full` anyway, and Supabase's
  certificate is signed by its own root CA, so the CA file is required; it is public and committed
  (`infra/certs/`, with its fingerprint to compare against the dashboard's download). Never
  `sslmode=no-verify`.
- **TLS, migrations (`DIRECT_URL`)**: `sslmode=require` (encrypted). Verifying the certificate in
  Prisma's schema engine is checked on staging (open item in `docs/week-1-summary.md`).
- **Session state through the transaction pooler**: we use none (no session `SET`, advisory locks,
  `LISTEN`/`NOTIFY`, temporary tables or `WITH HOLD` cursors; checked by search on day 7). Serializable
  and interactive transactions are fine: each runs on one server connection. If RLS is adopted later
  (D10), `set_config(…, true)` / `SET LOCAL` inside the transaction is the only safe form.
- **Database role**: the app and migrations both use `postgres` (through the pooler as
  `postgres.<ref>`) for now. It owns the tables and has `BYPASSRLS`; see D10.
- **Pool sizes**: each process opens at most 10 connections (`poolMax`); Supabase's pool size (per
  role, Database settings) limits the server side.
- **`vector`**: on Supabase it is enabled from the dashboard into the `extensions` schema (Supabase's
  convention), **before** the first `migrate deploy`. Our first migration runs `CREATE EXTENSION IF NOT
EXISTS vector`; the extension name is database-wide, so this is a no-op there and the extension stays
  in `extensions`. No column uses `vector` yet; the unqualified type name resolves through the
  `search_path` (Supabase's default includes `extensions`). The staging check script
  (`pnpm db:check-hosted`) confirms the schema, the search path and a `vector` cast. On a new Supabase
  project, never let the migration create it in `public` (Supabase advisor 0014).

## Consequences and follow-ups

- **Day 2 / Day 7:** connection strings checked and decided (above).
- **Day 7:** the Render Blueprint (`infra/render.yaml`) declares the API, the worker and Key Value,
  but **no database**. `DATABASE_URL` and `DIRECT_URL` are secrets set in the Render dashboard
  (`docs/staging-runbook.md`).
- **Row-level security:** decided on day 7 (D10): tenant client only; Data API roles' grants revoked.
- **Backups:** Supabase point-in-time recovery is a paid add-on (Pro plan and above). Staging is a free
  project without it; production needs Pro + PITR (`infra/new-instance.md`).
- **V1 plan:** updated by the plan owner: section 4.2 (tech stack and hosting plan) says Supabase in
  Singapore (V1 plan section 13, item 11). Nothing left to change.
