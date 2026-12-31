# Migration safety

Checked on 31 Dec 2026 (Week 10) for all 51 migrations. For whoever writes or deploys a schema change.

**Result:** every migration applies in order to an empty database (CI does it on every pull request, and
`packages/db/src/migrations.integration.test.ts` does it in every test run). A new instance starts empty, so none of
the 51 can lock anything there. The table below matters only if an old database, already full, is brought up to date.

## What locks, in one minute

| Statement                                        | What waits while it runs                                                          | Safer on a table with much data                                                                                      |
| ------------------------------------------------ | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `CREATE INDEX`                                   | Every write to the table, for the whole build                                     | `CREATE INDEX CONCURRENTLY`, alone in its own migration file                                                         |
| `ADD CONSTRAINT … CHECK`                         | Reads and writes, while every row is checked                                      | `ADD CONSTRAINT … NOT VALID`, then `VALIDATE CONSTRAINT` in the next migration: that one lets reads and writes go on |
| `ADD CONSTRAINT … FOREIGN KEY`                   | Writes to **both** tables, while every row is checked                             | The same two steps: `NOT VALID`, then `VALIDATE`                                                                     |
| `UPDATE` of a whole table                        | Writes to the same rows, until the migration commits                              | A job in batches after the deploy; the code copes with rows that are not done yet                                    |
| `ADD COLUMN` (empty, or with a constant default) | A moment only                                                                     | Fine as it is                                                                                                        |
| `ADD COLUMN … DEFAULT now()` or another function | Fine when the function is `STABLE`; a new ID or a random value rewrites the table | Add it empty, fill it in batches, then set the default                                                               |
| `DROP COLUMN`, `DROP TABLE`                      | A moment, but the version still running breaks                                    | Two releases: first stop using it, then drop it (CLAUDE.md rule 17)                                                  |
| `CREATE TRIGGER`                                 | Writes to the table, a moment                                                     | Fine as it is                                                                                                        |

"A moment" still has to wait for the longest query running on the table, and everything after it waits too. So start
such a migration with `SET lock_timeout = '5s';`: it then fails instead of stopping the app, and the deploy keeps the old
version.

## The migrations that would lock a full table

Only statements on tables made by an **earlier** migration are listed; a table made in the same file is empty.

| Migration                                                          | What                                                                                                                                                              | On a full database                                                                                                                                                                                        |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261228163000_day29_touches_and_segments`                        | Fills `contact_touches` from every lead and contact, updates every row of `contacts`, 3 indexes, 4 foreign keys and 1 check on `contacts`, all in one transaction | **The heaviest.** Contacts cannot be written for minutes at a few hundred thousand rows. Deploy at night, or split: columns first, then batches, then the indexes concurrently, then the keys `NOT VALID` |
| `20261230120425_week8_metrics_rollup`                              | Indexes on `contact_events` and `contact_touches`, the two tables that grow fastest                                                                               | New leads and imports wait while they are built. Make the two indexes concurrently beforehand                                                                                                             |
| `20261229090000_day33_business_deletion`                           | 2 indexes on `contacts`                                                                                                                                           | The same                                                                                                                                                                                                  |
| `20261228104841_day21_meta_dashboard`                              | Index on `ad_metrics_daily`                                                                                                                                       | Short: one row per ad and day                                                                                                                                                                             |
| `20261228082055_day20_campaign_management`, `…day21_campaign_hold` | Indexes, checks, a foreign key and an `UPDATE` on `campaigns` and `campaign_drafts`; a check on `approvals`                                                       | Short: a business has tens of campaigns                                                                                                                                                                   |
| `20261226174500_day16_lead_checks`                                 | Checks on `meta_leads`, `lead_forms`, `connected_assets`, `webhook_events`                                                                                        | Short, unless `webhook_events` holds millions                                                                                                                                                             |
| `20261226161143_day15_scheduled_task_pending_change`               | Foreign key from `scheduled_tasks` to `approvals`                                                                                                                 | Short                                                                                                                                                                                                     |
| `20261216124121_day5_ai_reference_data`                            | Check on `ai_usage`                                                                                                                                               | Short today; this table grows with every AI call                                                                                                                                                          |

The others only make new tables, add empty columns, or change reference data.

They are applied migrations, so they are **not edited** (rule 17). None needs a change before go-live.

## Rules from now on

1. Is the table one of these: `contacts`, `contact_events`, `contact_touches`, `contact_consents`, `contact_tag_links`,
   `activity_log`, `ai_usage`, `outbox_events`, `event_deliveries`, `notifications`, `webhook_events`,
   `ad_metrics_daily`, `business_metrics_daily`? Then use the right-hand column above.
2. `CREATE INDEX CONCURRENTLY` must be the **only** statement in its migration file: PostgreSQL refuses it inside a
   transaction, and several statements in one file are sent as one. If it is stopped half-way it leaves an invalid
   index: drop that (`DROP INDEX CONCURRENTLY`), run `prisma migrate resolve --rolled-back <name>`, deploy again.
3. The old version keeps running until the new one is ready. Whatever a migration does, the **old** code must still
   work with the new schema: add first, remove one release later.
4. Try a heavy migration on a copy first: `pnpm db:rehearse-restore` makes one of the local database, and
   Supabase restores a backup into a new project ([backup-and-restore.md](backup-and-restore.md)).

## Order of a deploy on Render

The API's pre-deploy command runs `prisma migrate deploy`. The worker is deployed at the same time, on its own. Until
31 Dec 2026 a new worker could start before the migration was done and fail its jobs on missing columns. Now the
worker's pre-deploy command waits for the migrations (`packages/db/scripts/wait-for-migrations.mjs`, 10 minutes at
most). If they fail, both services keep the old version.
