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
