# Backup and restore

Written on 31 Dec 2026 (Week 10) by Developer A, for whoever has to bring a deployment's data back. Facts about Supabase are
from its documentation on that day (links at the end). **Nothing here has been tried on Supabase yet:** production does
not exist. The local rehearsal in section 5 has been run.

## 1. What has to be saved, and where it is

| What                                           | Where                            | Backup                                                                                          | Without it                                                              |
| ---------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| All business data                              | Supabase (PostgreSQL)            | Pro: every day, the last 7 days. With Point-in-Time Recovery (PITR): any moment, see below      | Everything is lost                                                      |
| **The vault master key** (`VAULT_MASTER_KEYS`) | Render, and the password manager | **By hand, on the day it is made.** Keep old versions as long as a backup that used them exists | The stored Facebook connections cannot be read: every client reconnects |
| Files (photos, videos, brochures)              | Cloudflare R2                    | **None today** (section 6)                                                                      | Files are gone; the database still lists them                           |
| Waiting jobs                                   | Redis (Render Key Value)         | Paid plan: kept on disk by Render. Not on the free plan                                         | Section 4, step 6                                                       |
| Sign-in accounts                               | Clerk                            | Clerk's own                                                                                     | People cannot sign in                                                   |
| Settings of each service (environment)         | Render, Vercel                   | The password manager; the list is in [environment.md](environment.md)                           | Slow to set up again                                                    |

## 2. What Supabase gives us

|                            | Pro plan                       | Pro with the PITR add-on                                             |
| -------------------------- | ------------------------------ | -------------------------------------------------------------------- |
| How far back               | 7 days                         | 7 days (14 or 28 for more money)                                     |
| Data lost at worst         | **Up to 24 hours**             | About 2 minutes                                                      |
| Price, checked 31 Dec 2026 | In the plan                    | About USD 100 a month for 7 days, and it needs a larger compute size |
| Files (Supabase Storage)   | Not included. We do not use it | The same                                                             |

- The V1 plan asks for PITR in production, so `infra/new-instance.md` has it. It costs more than all the rest of an
  instance together: **Raja decides** whether the first client starts with it or with daily backups.
- The free plan (staging) has no backup we can restore from the dashboard. Staging holds test data only.
- A restore **replaces** the project's database, and the project cannot be used while it runs. How long depends on the
  size; Supabase gives no number. Expect minutes for a database below 1 GB, and measure it in the first rehearsal.

## 3. Who does what

| Role                    | Who                    | Does                                                                |
| ----------------------- | ---------------------- | ------------------------------------------------------------------- |
| Decides that we restore | Raja, with Developer A | A restore throws away everything written since the moment chosen    |
| Restores                | Developer A            | Section 4. A second person with access must be named before go-live |
| Tells the clients       | Raja                   | Before the app is stopped, and after                                |
| Checks the app          | Developer B            | Sign-in, contacts, files, the dashboard                             |

## 4. Restoring production, step by step

**First: is a restore needed at all?** One deleted contact or campaign comes back in the app, or from a copy (step 3).
A bad deploy is rolled back on Render; the data stays.

1. **Stop the writing.** Render → suspend the worker, then the API. Note the time (UTC).
2. **Choose the moment**, a little before things went wrong.
3. **Restore into a new project first** (Supabase: Database → Backups → Restore to a new project). The old one stays as
   it is, and you can look before you decide. Restoring over the old project is the last choice.
4. **Set up the new project:** Data API off, TLS enforced, our CA certificate (`infra/new-instance.md`, step 1).
   Supabase says that some settings are not copied, so check each one.
5. **Point the app at it:** `DATABASE_URL` and `DIRECT_URL` on the API and the worker. In the API's Shell, or from a
   computer with those two values: `pnpm db:check-hosted` must end with "All checks passed".
6. **Empty Redis**, because its jobs belong to the time after the backup: make a new Key Value instance and set its
   address on both services. The outbox queues again what had not been sent. **Scheduled tasks are the gap:** a task
   whose job was already in Redis (a planned campaign start, the 15-minute check for leads) does not come back by itself.
   See "What is still missing".
7. **Start the API, check `/api/v1/ready`, sign in.** Then start the worker with `META_PUBLISH_ENABLED=false`.
8. **Compare with Facebook before publishing again.** Campaigns made after the backup exist on Facebook and not here.
   Look in Ads Manager, stop what should not run, then switch publishing on.
9. **Leads:** for every form the 15-minute check reads back to the last time it looked, 30 days at most, so leads that
   came in after the backup are read again.
10. **Deleted people and businesses:** whoever was erased after the moment of the backup is back. The erase requests
    are in the activity log of the **old** database: read them there and erase them again. This is a legal duty, so
    keep the old project until it is done.
11. Write down what happened, how long each step took, and what was lost.

## 5. The rehearsal on a developer's computer

```sh
pnpm db:rehearse-restore
```

It dumps the local database, restores it into a new one with a random name, compares every table's rows and the number
of indexes, constraints, triggers and functions, runs `prisma migrate status` and `pnpm db:check-hosted` on the copy, and
deletes the copy and the dump. It refuses a database that is not local.

**Result on 31 Dec 2026:** passed. 487,045 rows and 51 migrations: dump 2.3 seconds, restore 5.9 seconds, all 83 counts
equal, `pnpm db:check-hosted` passed on the copy. The first try stopped at the hosted check, only because the local
database does not search the schema `extensions` by itself, as Supabase does; the script now sets that on the copy.

**On Supabase, before the first client, and then every 3 months:** restore a backup into a new project, run step 5
against it from a computer, write the time into this file, delete the project. It costs one more project for those hours.

## 6. What is still missing

| Gap                                                      | Plan                                                                                                                                                                                                     | Who         |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Scheduled tasks are not queued again when Redis was lost | A check in the worker's hourly maintenance: tasks that were due more than an hour ago and have no job are queued again. It reads the task IDs of every business, so it needs approval (CLAUDE.md rule 8) | Dev A, Raja |
| Files have no backup                                     | A second R2 bucket with a nightly copy, or accept it for V1: clients have their originals                                                                                                                | Raja        |
| A second person who can restore                          | Give access to Supabase, Render and the password manager, and let them run the first rehearsal                                                                                                           | Raja        |
| Erase requests after the backup have to be found by hand | Good enough while there are few clients                                                                                                                                                                  | Dev A       |

## Sources

- https://supabase.com/docs/guides/platform/backups
- https://supabase.com/docs/guides/platform/clone-project
- https://supabase.com/pricing
