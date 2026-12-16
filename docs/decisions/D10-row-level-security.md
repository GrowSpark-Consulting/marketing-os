# D10: Row-level security (second safety layer)

**Status:** Spike done, 15 Dec 2026 (day 2). **Result:** RLS works as a second layer, with the
conditions below. **Decision:** the tenant-scoped client stays mandatory and is the enforced layer
for V1. RLS is **not enabled** in the migrations yet; it is re-decided once the Supabase project
exists (TODO below). This recommendation needs Raja's / the team's review.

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

## Why not now

- The tenant client is already enforced (CLAUDE.md rule 3, ESLint import guard, isolation tests).
- RLS only helps if the runtime role cannot bypass it, and on Supabase the role Prisma uses is not
  known yet: the default `postgres` role owns the tables (it skips RLS without `FORCE`), and a
  dedicated Prisma role may be created with `BYPASSRLS`. Enabling policies without settling the role
  gives false comfort.
- It changes every query path (transactions everywhere), so it should be done once, deliberately.

## TODO when the Supabase project exists (Developer A)

- Check which role Prisma connects with on Supabase, whether it owns the tables, and whether it has
  `BYPASSRLS` (`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`).
- Check that a dedicated runtime role (no `BYPASSRLS`, not the owner) can be created and used through
  the Supavisor transaction pooler, and that `set_config(…, true)` behaves the same there.
- Then decide: enable RLS (steps above) or keep the tenant client as the only layer. Update this file.
