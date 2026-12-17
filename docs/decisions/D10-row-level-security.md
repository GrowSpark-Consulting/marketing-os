# D10: Row-level security (second safety layer)

**Status:** Decided, 17 Dec 2026 (day 7), by Nithisha, after the Supabase project existed.
Spike done 15 Dec 2026 (day 2).

## Decision (day 7)

1. **The tenant-scoped client stays the only tenant-isolation layer for V1.** Row-level security
   policies are **not** enabled.
2. **The app and migrations connect as Supabase's `postgres` role** (through the pooler, D8).
3. **Supabase's Data API roles get no access to our tables.** Migration
   `day7_revoke_data_api_grants` revokes every privilege of `anon`, `authenticated` and
   `service_role` on the tables, sequences and functions in `public`, and changes the default
   privileges of the migrating role so tables created later get none either. The Data API is also
   switched off in the project (runbook). Guarded by role existence, so it is a no-op locally and in
   CI; `data-api-grants.integration.test.ts` proves it on a database with Supabase-style grants.
4. **Real RLS stays possible later** (Week 2 or after, not scheduled): the steps under "What adopting
   RLS would need" below, with a dedicated runtime role.

### Why not RLS now

- **Supabase's roles bypass it.** Supabase's docs (Row Level Security, checked 17 Dec 2026): "On
  Supabase the owner is `postgres`, which has `bypassrls`"; `service_role` also has `bypassrls`, and
  the dedicated `prisma` role in Supabase's own Prisma guide is created `with … bypassrls`. Policies
  would do nothing for any of these roles; enabling them would give false comfort.
- **Making it work changes every query path on the day we go live.** It needs a separate runtime role
  (not the owner, no `BYPASSRLS`, its own password in `DATABASE_URL`), `FORCE ROW LEVEL SECURITY`, a
  policy per table, `set_config('app.current_business_id', …, true)` in a transaction around every
  tenant query, and policies or a separate role for the deliberate cross-business paths (identity
  store, outbox relay, vault rotation). That is a design task of its own, not a security-pass fix.
- **The tenant client is enforced and tested**: CLAUDE.md rule 3, ESLint and import guards, the
  tenant-isolation tests, the route-wide isolation suite over every business route, and composite
  foreign keys (D12) in the database.
- **The real exposure on Supabase is the Data API**, not our own role: its roles get full grants on new
  public tables by default. That is closed by the revoke migration and by keeping the Data API off.

## What the spike tested

`packages/db/src/rls.spike.integration.test.ts` (PostgreSQL 17, Docker; also runs in CI). It uses a
scratch schema with copies of `businesses` and `business_settings`, two non-superuser roles (a table
owner and a runtime role with only SELECT/INSERT/UPDATE/DELETE) and this policy:

```sql
ALTER TABLE business_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON business_settings
  USING      (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);
-- per transaction (same as SET LOCAL):
SELECT set_config('app.current_business_id', '<business id>', true);
```

## Results

| Check                                                                  | Result                                                           |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Runtime role, no business set                                          | Sees **no rows** (fails closed)                                  |
| Runtime role, business set with `set_config(…, true)` in a transaction | Sees only that business's rows                                   |
| Same connection, next transaction                                      | Setting is gone: safe with connection pooling                    |
| Insert a row for another business                                      | Rejected by `WITH CHECK` (`violates row-level security policy`)  |
| Update / delete another business's rows                                | 0 rows affected                                                  |
| `businesses` (tenant root) with `id = setting`                         | Only the current business                                        |
| **Table owner**                                                        | **Skips RLS** unless `FORCE ROW LEVEL SECURITY` is set           |
| Table owner with `FORCE ROW LEVEL SECURITY`                            | Policies apply                                                   |
| **Superuser or a role with `BYPASSRLS`**                               | **Always skips RLS**, even with `FORCE`                          |
| Prisma (adapter-pg) in an interactive transaction after `set_config`   | Works: only that business's rows                                 |
| Tenant client without `set_config`                                     | Sees nothing: the tenant client does not set the variable itself |

## What adopting RLS would need

1. **A separate runtime database role** for `DATABASE_URL`: not the table owner, no `BYPASSRLS`, not a
   superuser. Migrations keep running as the owner through `DIRECT_URL` (D8). Also set `FORCE ROW
LEVEL SECURITY` so a mistake in roles fails closed.
2. **`set_config('app.current_business_id', …, true)` at the start of every transaction** that touches
   business tables, applied inside packages/db (the tenant client refuses raw SQL). Prisma's
   documented pattern wraps each operation in a batch `$transaction([set_config, query])`; interactive
   transactions run `set_config` first. Every query becomes a transaction (extra round trips).
3. **Never** use session-level `SET` (without `LOCAL`): with a pooler it would leak to the next client.
4. A policy per business table, added in the same migration as the table (the schema guard can check it).
5. Raw SQL helpers and background jobs set the variable the same way.

## Why not at the spike (day 2)

- The tenant client is already enforced (CLAUDE.md rule 3, ESLint import guard, isolation tests).
- RLS only helps if the runtime role cannot bypass it, and on Supabase the role Prisma uses is not
  known yet: the default `postgres` role owns the tables (it skips RLS without `FORCE`), and a
  dedicated Prisma role may be created with `BYPASSRLS`. Enabling policies without settling the role
  gives false comfort.
- It changes every query path (transactions everywhere), so it should be done once, deliberately.

## Checks on staging (Developer A)

`pnpm db:check-hosted` (day 7) prints the connected role's attributes
(`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`), whether any
Data API role still has a privilege on a table in `public`, and the `vector` extension's schema. The
result on staging is recorded in `docs/week-1-summary.md` (Day 7).

If RLS is adopted later: check that a dedicated runtime role can log in through the Supavisor
transaction pooler (`<role>.<project-ref>`), and that `set_config(…, true)` behaves the same there.
