# New client instance (production) runbook

V1 plan 9.4: one codebase, one deployment blueprint; each client gets its own **production**
instance (D7) with its own database, Redis, keys and accounts. Week 2 turns this into a script
(V1 plan 9.4 item 6: "a new client instance takes about an hour").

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
   both services.
4. **Vercel**: a project for the instance's web app (staging runbook, step 5), its own domain.
5. **Clerk**: production instance, domain, keys; `CORS_ORIGINS` and `WEB_APP_URL` = the web address.
6. **Resend**: verified domain, sending key, `EMAIL_FROM`.
7. **OpenAI**: the instance's project and key (V1 plan 9.8), spend limit and alerts.
8. **Sentry**: DSN on both services, alert rules. Errors are always all sent; tracing is sampled at
   0.1 by default (`SENTRY_TRACES_SAMPLE_RATE` to change it; never set it above 0.1 on the free
   plan). Set a per-key rate limit under Project Settings → Client Keys (docs/ops/cost-and-limits.md).
   **Storage lifecycle backup**: not applied yet. Lifecycle rules match key prefixes only and our
   keys start with the business ID, so a rule cannot target exports or imports across businesses
   without deleting brochures. Options and the pending decision: docs/ops/cost-and-limits.md
   ("Lifecycle backup for temporary files"). Until then the clean-up jobs are the only deletion.
9. **Shared apps**: add the instance's address to the shared Meta, Google and LinkedIn apps
   (V1 plan 9.4 item 7; from Week 2). Meta (day 13, D23), in the Meta app dashboard, with
   `WEB` = the instance's `WEB_APP_URL` and `API` = its API address:
   - Facebook Login for Business → Settings → Valid OAuth Redirect URIs: `WEB/connections/meta/callback`
     (exact, https; one per deployment).
   - Deauthorize callback URL: `API/api/v1/connections/meta/deauthorize`.
   - Data Deletion Request URL: `API/api/v1/connections/meta/data-deletion` (Meta then links users
     to `WEB/meta/data-deletion?code=…`).
   - Render (API and worker): `META_APP_ID`, `META_APP_SECRET`, `META_LOGIN_CONFIG_ID` (all three,
     same values on both services). The support address on the deletion page is the platform
     setting `support.email` (seeded by migration; change it with a migration).
10. **Smoke test**: `/health`, `/ready`, `pnpm db:check-hosted` in the API Shell, a real sign-in, a
    test AI job, an invitation email, logs free of secrets (staging runbook, step 8; no seed).
11. Record the instance (URLs, Render/Supabase/Vercel project names, plan, owner) in the team's
    instance list, and its monthly hosting cost (V1 plan 9.4 item 8).
