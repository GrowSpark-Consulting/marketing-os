# New client instance (production) runbook

V1 plan 9.4: one codebase, one deployment blueprint; each client gets its own **production**
instance (D7) with its own database, Redis, keys and accounts. Week 2 turns this into a script
(V1 plan 9.4 item 6: "a new client instance takes about an hour").

**Script (Day 14, 26 Dec 2026):** `infra/scripts/instance.mjs` prints every step for a named instance,
with the exact names, commands, dashboard clicks, environment values and an **estimated monthly cost
per resource** (official pricing pages, date in the output). Today it has only `--dry-run`: it creates
nothing and calls no provider (Render and R2 are not purchased yet); without `--dry-run` it refuses.

```
pnpm instance:new -- --instance acme --env production --dry-run --web-domain app.acme.in --api-domain api.acme.in
pnpm instance:new -- --instance instance-test --env staging --dry-run
pnpm instance:delete -- --instance instance-test --env staging --dry-run
```

The steps are the staging runbook's (`docs/staging-runbook.md`), with the **production
differences below**. Changed on day 7 (17 Dec 2026): the database is **Supabase**, not Render
Postgres (D8); the Render Blueprint has no database.

## Production differences (never copy the staging setting)

| Part                  | Staging (`docs/staging-runbook.md`)                           | **Production / client instance**                                                                                                                                          |
| --------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Redis (Key Value)** | `free`: **no persistence**, 25 MB, 50 connections             | **Paid plan (`256mb` or larger) with persistence (`persistenceMode: journal-snapshot`, Render's default on paid plans) and `maxmemoryPolicy: noeviction`.** Never `free`. |
| Database (Supabase)   | Free project (pauses when idle, no PITR)                      | **Pro plan or higher + Point-in-Time Recovery add-on** (V1 plan: PITR required; Supabase offers it on Pro and above). Own project per instance, Singapore                 |
| `APP_ENV`             | `staging`                                                     | `production` (also turns off `/api/v1/docs` and the fake AI provider; `staging:seed` refuses)                                                                             |
| `OPENAI_API_KEY`      | optional (fake provider)                                      | **required**: the instance's own OpenAI project key, with spend limit and alerts at 50 % / 80 %                                                                           |
| Email                 | Resend without a domain (`onboarding@resend.dev`, owner only) | Resend with **GrowSpark's verified domain**; `EMAIL_FROM` on that domain                                                                                                  |
| Sign-in               | Clerk Development instance (`*_test_` keys)                   | Clerk **Production** instance with its own domain (`*_live_` keys); `CORS_ORIGINS` = the instance's web address                                                           |
| Vault key             | staging key                                                   | a **new** key per instance (`packages/vault/README.md`), in the password manager; never reused                                                                            |
| Sentry                | optional                                                      | **required**: `SENTRY_DSN` set, alert rules on                                                                                                                            |
| API and worker plans  | `0.5c-512mb`                                                  | at least `0.5c-512mb`; size per client load                                                                                                                               |
| Branch / deploys      | `main`, `autoDeployTrigger: checksPass`                       | `main` only, `autoDeployTrigger: checksPass`                                                                                                                              |
| Test data             | `pnpm staging:seed`                                           | **none** (the scripts refuse `APP_ENV=production`)                                                                                                                        |

## Steps

1. **Supabase**: new project in Singapore on Pro; turn on PITR; Data API **off**; enable `vector`
   in the `extensions` schema **before** the first deploy; enforce SSL; check the CA fingerprint
   (`infra/certs/README.md`); build `DATABASE_URL` (transaction pooler 6543,
   `sslmode=verify-full&sslrootcert=infra/certs/supabase-root-2021-ca.crt`) and `DIRECT_URL`
   (session pooler 5432, `sslmode=require`) as in the staging runbook, step 1.
2. **Vault key**: generate a new one (staging runbook, step 2).
3. **Render**: copy `infra/render.yaml` to the instance's Blueprint file with: names
   `marketing-os-<client>-…`, `APP_ENV: production`, **Key Value `plan: 256mb` (or larger) and no
   `free`**, `maxmemoryPolicy: noeviction` kept, branch `main`. Enter the `sync: false` values on
   both services (the whole list: `docs/ops/environment.md`). In Settings → Notifications: email or Slack for
   failures; that is how we hear of a dead worker.
4. **Vercel**: a project for the instance's web app (staging runbook, step 5), its own domain.
5. **Clerk**: production instance, domain, keys; `CORS_ORIGINS` and `WEB_APP_URL` = the web address.
6. **Resend**: verified domain, sending key, `EMAIL_FROM`.
7. **OpenAI**: the instance's project and key (V1 plan 9.8), spend limit and alerts.
8. **Sentry**: DSN on both services, the alerts of `docs/ops/monitoring.md` (section 1). Errors are always all sent; tracing is sampled at
   0.1 by default (`SENTRY_TRACES_SAMPLE_RATE` to change it; never set it above 0.1 on the free
   plan). Set a per-key rate limit under Project Settings → Client Keys (docs/ops/cost-and-limits.md).
   **Storage (R2)**: three buckets `<instance>-<env>-files-private`, `-media-public` and
   `-files-temp`; CORS from `infra/r2-cors.json` plus the instance's web address on all three; public
   access only on media-public (custom domain `media.<platform-domain>`, D21); lifecycle rules **only
   on files-temp**: `exports/` 1 day, `imports/` 7 days, `import-reports/` 7 days
   (docs/ops/cost-and-limits.md). Token with Object Read & Write on these three buckets only. All
   `STORAGE_*` values or none (`STORAGE_TEMP_BUCKET` included).
9. **Shared apps**: add the instance's address to the shared Meta, Google and LinkedIn apps
   (V1 plan 9.4 item 7; from Week 2). Meta (day 13, D23), in the Meta app dashboard, with
   `WEB` = the instance's `WEB_APP_URL` and `API` = its API address:
   - Facebook Login for Business → Settings → Valid OAuth Redirect URIs: `WEB/connections/meta/callback`
     (exact, https; one per deployment).
   - Only once, for GrowSpark's own deployment (the hub of step 10), never for a client's:
     - Deauthorize callback URL: `API/api/v1/connections/meta/deauthorize`.
     - Data Deletion Request URL: `API/api/v1/connections/meta/data-deletion` (Meta then links users
       to `WEB/meta/data-deletion?code=…`).
     - Webhooks → Page → `leadgen`: `API/api/v1/webhooks/meta`, verify token = `META_WEBHOOK_VERIFY_TOKEN`.
   - Render (API and worker): `META_APP_ID`, `META_APP_SECRET`, `META_LOGIN_CONFIG_ID` (all three,
     same values on both services). The support address on the deletion page is the platform
     setting `support.email` (seeded by migration; change it with a migration).
10. **Forwarder: tell the hub about the new client** (day 22, D23 "Forwarder"; for **every** new client).
    Without it the client gets no lead at once (only the check every 15 minutes) and never hears that a
    person removed the app.
    1. Pick a short name, for example `acme`: 2 to 40 small letters, digits or `-`. Never change it later.
    2. Make a secret, a new one for every client, and keep it in the password manager:
       `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`
    3. **Client's deployment**, API **and** worker: `FORWARDER_MODE=spoke`, `FORWARDER_NAME=acme`,
       `FORWARDER_HUB_URL=https://<GrowSpark's API address>`, `FORWARDER_SECRET=<the secret>`. Deploy.
    4. **GrowSpark's deployment (hub)**, API **and** worker: add
       `acme|https://<the client's API address>|FORWARDER_SECRET_ACME` to `FORWARDER_SPOKES` (entries separated
       by commas) and set `FORWARDER_SECRET_ACME=<the same secret>`. The first time also `FORWARDER_MODE=hub`
       and `FORWARDER_NAME=growspark`. Deploy.
    5. **Check:** within 15 minutes the client's worker log says "pages told to the hub". A 401 there means the
       name or the secret differ. Turn leads on for a Page and send a test lead: it shows in the client's
       contacts within a minute. `pnpm forwarder:failed` in the hub's API Shell lists what could not be delivered.
    - **New secret:** set it on both sides. What fails in between is tried again by itself.
11. **Migrations and reference data**: the API deploy runs `prisma migrate deploy` first
    (`preDeployCommand`); the worker's deploy waits for them. Before a release with a heavy migration:
    `docs/ops/migration-safety.md`. Backups and restoring: `docs/ops/backup-and-restore.md`. `platform_settings`, `ai_model_defaults` and `ai_feature_tiers` are seeded
    **by the migrations**; `pnpm db:check-hosted` in the API Shell prints "OK reference data in …"
    for each (counts only).
12. **First Owner**: in the instance's Clerk production application, Restrictions → Sign-up mode
    **Restricted**, then Users → Invite the client's Owner email. They sign up and create their
    business; its creator is its Owner (D2). Everyone else is invited by that Owner in the app.
13. **Smoke test**: `/health`, `/ready`, `pnpm db:check-hosted` in the API Shell, a real sign-in, a
    test AI job, an invitation email, logs free of secrets (staging runbook, step 8; no seed).
14. Record the instance (URLs, Render/Supabase/Vercel project names, plan, owner) in the team's
    instance list, and its monthly hosting cost (V1 plan 9.4 item 8).

### Meta note: one shared app, one set of callbacks (solved on day 22)

Valid OAuth Redirect URIs take one entry per instance. The webhook, the Deauthorize callback URL and the Data Deletion
Request URL are **one per Meta app** and point at GrowSpark's own production instance, the hub. It passes a lead to the client
that has the Page, and a removal to every client (step 10). One Page can have its leads on in one deployment only.

## Estimated monthly cost (dry run, prices checked 26 Dec 2026)

Estimates from the official pricing pages (USD). Re-check before relying on them.

| Resource                            | Production instance                               | Test / staging instance          |
| ----------------------------------- | ------------------------------------------------- | -------------------------------- |
| Supabase (Pro incl. Micro compute)  | 25                                                | 0 (Free; max 2 free projects)    |
| Supabase PITR, 7 days               | 100                                               | 0                                |
| Render API, 0.5c-512mb              | 7                                                 | 7                                |
| Render worker, 0.5c-512mb           | 7                                                 | 7                                |
| Render Key Value                    | 10 (256mb, persisted)                             | 0 (free, no persistence)         |
| Vercel web project                  | 0 (team plan)                                     | 0                                |
| R2, three buckets                   | 0 up to 10 GB/account                             | 0                                |
| Clerk, Resend, Sentry               | 0 on free tiers                                   | 0                                |
| OpenAI                              | usage, ≤ hard limit                               | usage, ≤ hard limit (or fake AI) |
| **Total per instance**              | **≈ 149 + usage**                                 | **≈ 14 + usage**                 |
| Shared once for the team (optional) | Render Pro workspace 25, Vercel Pro 20 per member | same                             |

A test instance kept for one day costs well under a dollar on Render (compute is charged for the
time it exists); the risk is forgetting it. Use the delete checklist below the same day.

## Delete an instance (so a test instance never keeps costing money)

Run `pnpm instance:delete -- --instance <name> --env <env> --dry-run` for the checklist with the
names filled in. In plain words:

1. **Check** it is the right instance. Production: only on the client's written request, after the
   business export (D25).
2. **Render** (this stops most of the cost): open the API, the worker and the Key Value → Settings →
   at the bottom **Delete** (type the name). Then delete the Blueprint and the environment group.
   Remove the instance's Blueprint file in a pull request.
3. **Vercel**: the project → Settings → General → **Delete Project**; remove its domain.
4. **Supabase**: the project → Project Settings → General → **Delete project** (PITR stops with it).
5. **Cloudflare R2**: a bucket must be empty before it can be deleted. On each of the three buckets
   add a lifecycle rule "delete all objects after 1 day" (no prefix), wait a day, then Settings →
   **Delete bucket**. Delete the instance's R2 API token and any custom domain.
6. **OpenAI**: revoke the instance's key and archive its project.
7. **Clerk**: delete the instance's application. **Meta**: remove its redirect address (and the
   callbacks if they pointed at it). **Forwarder**: on the hub (API and worker) take its entry out of
   `FORWARDER_SPOKES` and delete its secret; its Pages can be linked elsewhere once the
   worker has restarted. **Resend / Sentry**: revoke its own keys if it had any.
8. **Vault key**: mark it "retired" in the password manager; delete it after 30 days.
9. **Next day**: the Render, Vercel, Supabase and Cloudflare billing pages show nothing running for
   it. Mark it deleted, with the date, in the team's instance list.

## The day staging goes live (once Render and R2 are paid)

For Developer A, in this order (`pnpm instance:new -- --instance growspark --env staging --dry-run`
prints the same steps with names):

1. **R2**: create `growspark-staging-files-private`, `growspark-staging-media-public`,
   `growspark-staging-files-temp`; CORS, public r2.dev address on media-public, the three lifecycle
   rules on files-temp, the token (docs/staging-runbook.md section 10).
2. **Render**: New → Blueprint → `infra/render.yaml`; enter the `sync: false` values on the API and
   the worker (staging runbook sections 6–7), including `VAULT_MASTER_KEYS`, the `STORAGE_*` values
   and, when the Meta app is ready, the three `META_*` values.
3. **Deploy**: the first deploy runs the migrations. Then in the API Shell: `pnpm db:check-hosted`
   (all OK, including the reference data).
4. **Smoke test**: `/api/v1/health`, `/api/v1/ready` (database, Redis, storage up).
5. **Seed**: set `STAGING_TEST_USERS`, then `pnpm staging:seed -- --confirm staging`. Note the
   printed **Business A** ID.
6. **Vercel**: set the staging web project's API URL to the Render API address; redeploy.
7. **Send Dev B**: the staging API URL, the Business A ID (and Business B's for isolation checks),
   and "storage is on": she then runs `docs/developer-b/media-storage-verification.md` section 2
   and the Playwright suite with no skipped test (her blockers 6 and 8).
8. **Then**: the Day 10 end-to-end runs and the Meta connect on staging (Week 2 plan, day 14), and
   the R2 and media checklist results recorded with date and commit.
