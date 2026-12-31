# Staging runbook (Week 1, day 7)

Click-by-click set-up of **staging**: Supabase (database), Render (API, worker, Key Value), Vercel
(web app), Clerk (sign-in), Resend (email), then the smoke test. Every manual step is numbered; the
list at the end becomes the client-instance script in Week 2 (`infra/new-instance.md`).

**Rules while doing this**

- Secret values go only into the dashboards and the team password manager. Never into chat, a
  file in the repository, a ticket or a screenshot.
- Everything runs in **Singapore**.
- Staging is not production: free Supabase project, **free Key Value (no persistence)**, Clerk
  Development instance, Resend without a domain, fake AI until our OpenAI key exists.
  **Production never copies these** (see `infra/new-instance.md`).

## Status (17 Dec 2026)

| Step                                | Status                                                                                                      |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1 Supabase                          | **Done**: Singapore, Data API off, pgvector in `extensions`, SSL enforced, CA fingerprint verified (1.4)    |
| 2 Vault key                         | Not yet: generate it when step 6 starts (it is only ever pasted into Render)                                |
| 3 Resend                            | **Done**: sending-access key created, in the password manager                                               |
| 4 Clerk                             | **Done**: Development instance keys; the 5 test users (4.4) created                                         |
| 5 Vercel                            | **Done**: `marketing-os-staging` deployed at `https://marketing-os-staging-ten.vercel.app`                  |
| 6 Render, 7 Vercel API URL, 8 smoke | **Pending: Render card.** We cannot add a payment method to Render yet; planned for the week of 21 Dec 2026 |
| 9 Sentry                            | After step 8 passes                                                                                         |

> **Pending: Render card.** Until Render has a payment method, staging has no API, worker or Key
> Value. The web app loads and sign-in works, but every API call fails (the API address does not
> exist yet). Steps 6–8 below are written and ready; start at step 2 (vault key), then step 6.
> Pull request #26 is merged first, so the Blueprint deploys from **`main`**.

**Names used below** (change them only if a name is taken, then use yours everywhere):

| What             | Name                          | Address                                                     |
| ---------------- | ----------------------------- | ----------------------------------------------------------- |
| Supabase project | `marketing-os-staging`        | (exists)                                                    |
| Vercel project   | `marketing-os-staging`        | `https://marketing-os-staging-ten.vercel.app` = **WEB URL** |
| Render API       | `marketing-os-staging-api`    | `https://marketing-os-staging-api.onrender.com` = **API**   |
| Render worker    | `marketing-os-staging-worker` | (no address)                                                |
| Render Key Value | `marketing-os-staging-kv`     | internal only                                               |

The WEB URL has **`-ten`** at the end: Vercel gave that address because
`marketing-os-staging.vercel.app` was already taken. Use the `-ten` address everywhere
(`CORS_ORIGINS`, `WEB_APP_URL`, Clerk). The API address is a plan until Render creates it (6.6).

Order: **1 Supabase → 2 vault key → 3 Resend → 4 Clerk → 5 Vercel → 6 Render → 7 Vercel API URL → 8 smoke test**.
Vercel comes before Render because the API needs the web address (CORS and Clerk's authorized
parties) and Render asks for it when the Blueprint is created.

---

## 1. Supabase (database)

The project `marketing-os-staging` exists in Singapore, the Data API is off, and pgvector is enabled
in the `extensions` schema.

1.1 **Check the Data API is off**: Project Settings > Data API (or Integrations > Data API): "Enable
Data API" is off. Keep it off (D10). Our migration also revokes the Data API roles' grants.

1.2 **Check pgvector**: Database > Extensions > search `vector`: enabled, schema **`extensions`**.
(It must be enabled **before** the first deploy, so our migration does not create it in `public`.)

1.3 **Database password**: if you do not have it in the password manager, Project Settings >
Database > "Reset database password", generate a strong one, save it in the password manager.
It goes into the two connection strings below. If it contains characters other than letters,
digits, `-`, `.`, `_` or `~`, URL-encode them (e.g. `@` → `%40`, `/` → `%2F`, `#` → `%23`).

1.4 **Check the CA certificate**: Database > Settings (or Project Settings > Database) > "SSL
Configuration" > **Download certificate**. On your machine:

```sh
openssl x509 -in <downloaded file> -noout -fingerprint -sha256
```

It must print `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`
(the committed `infra/certs/supabase-root-2021-ca.crt`). **If it differs, stop and tell Developer A.**

1.5 (Recommended) Same page: **"Enforce SSL on incoming connections"**: on.

1.6 **The two connection strings.** Click **Connect** (top of the project page) > "Connection
string" > type **URI**. Do not use "Direct connection": it is IPv6 only and Render connects over IPv4.

| Variable       | Supabase choice                    | What to build (one line, no spaces)                                                                                                        |
| -------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL` | **Transaction pooler** (port 6543) | `postgresql://postgres.<ref>:<password>@<pooler-host>:6543/postgres?sslmode=verify-full&sslrootcert=infra/certs/supabase-root-2021-ca.crt` |
| `DIRECT_URL`   | **Session pooler** (port 5432)     | `postgresql://postgres.<ref>:<password>@<pooler-host>:5432/postgres?sslmode=require`                                                       |

Copy the host and user exactly as Supabase shows them (`aws-<n>-ap-southeast-1.pooler.supabase.com`,
user `postgres.<project ref>`); only replace `[YOUR-PASSWORD]` and add the part after `?`.
Do **not** add `pgbouncer=true` (D8). Keep both strings in the password manager only.

Why: the app uses the transaction pooler (D8); migrations need a session (session pooler). The
app verifies the database's certificate with Supabase's root CA (`sslmode=verify-full`); the path
is relative to the repository root, where the API and worker run.

> Free Supabase projects **pause after about a week without activity**. If staging stops answering
> with `/ready` → 503 database, open the project in Supabase and "Restore".

## 2. Vault master key (staging only)

2.1 On your machine, in any folder, run the command from `packages/vault/README.md`:

```sh
node -e "console.log('v1:' + require('node:crypto').randomBytes(32).toString('base64'))"
```

2.2 Save the output in the password manager as "Marketing OS staging VAULT_MASTER_KEYS". It is
pasted into Render in step 6 (API and worker, the same value). Then clear the terminal.
Never reuse it for production or a client instance; never use your local key.

## 3. Resend (email)

We have no verified domain yet. **What staging can send** (Resend docs, checked 17 Dec 2026):

- Sender must be `onboarding@resend.dev` (our `EMAIL_FROM` is `Marketing OS Staging <onboarding@resend.dev>`).
- Recipient must be **the email address of the Resend account owner**. Any other address is refused
  by Resend (403 `validation_error`: "You can only send testing emails to your own email address").
- Free plan: 100 emails a day, 3,000 a month, 10 requests a second.

What that means on staging: an invitation to **your own Resend sign-in address** arrives; an
invitation to anyone else is created normally (the invitee can still accept it if they get the link
another way), but its email job fails at once with `VALIDATION_ERROR` (status 403) and is not
retried. Approval alert emails behave the same. Verify GrowSpark's domain in Resend (Week 1 plan
section 9) to lift this; then only `EMAIL_FROM` changes.

3.1 Resend > **API Keys** > "Create API Key": name `marketing-os-staging`, permission **Sending
access**, domain: all (no domain exists yet). Copy the key (`re_…`) once into the password manager.
It goes into Render in step 6 as `RESEND_API_KEY`.

## 4. Clerk (sign-in, Development instance)

4.1 Clerk Dashboard > the Marketing OS application > **Development** instance > **API keys**:

- Secret key (`sk_test_…`): Render `CLERK_SECRET_KEY` (API and worker) and Vercel `CLERK_SECRET_KEY`.
- Publishable key (`pk_test_…`): Vercel `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`.

4.2 **Allowed origins / authorized parties.** Clerk's docs have no dashboard setting for this; the
check is in our API: it accepts a session token only if its `azp` (the page that minted it) is in
`CORS_ORIGINS`. So `CORS_ORIGINS` on Render must be exactly the **WEB URL**
(`https://marketing-os-staging-ten.vercel.app`, no trailing slash). Add more origins comma-separated,
e.g. `http://localhost:3000` is **not** allowed on staging (https only).

4.3 Development instances allow up to 100 users and work on `*.vercel.app` (Clerk docs: production
keys cannot be used on a host's preview domain). Users sign in with email code or Google as on local.

4.4 **Test users** (for the seed and for Developer B). Clerk Dashboard > Users > **Create user**, five
times. Use Clerk test emails (the `+clerk_test` part means no email is sent; the code is always
`424242` on a Development instance):

| Seat     | Email                                | Role                                  |
| -------- | ------------------------------------ | ------------------------------------- |
| `owner`  | `mos-owner+clerk_test@example.com`   | Owner of Staging A                    |
| `admin`  | `mos-admin+clerk_test@example.com`   | Admin of Staging A                    |
| `editor` | `mos-editor+clerk_test@example.com`  | Editor of Staging A                   |
| `viewer` | `mos-viewer+clerk_test@example.com`  | Viewer of Staging A                   |
| `ownerB` | `mos-owner-b+clerk_test@example.com` | Owner of Staging B (isolation checks) |

Created users have a verified email. Sign in on the web app with the email, then code `424242`.

## 5. Vercel (web app, Developer B's `apps/web`)

5.1 Vercel > **Add New > Project** > import `GrowSpark-Consulting/marketing-os`.

5.2 Project name **`marketing-os-staging`**. Framework: Next.js (detected). **Root Directory:
`apps/web`** (leave "Include files outside the root directory" on: the app uses
`packages/contracts`). Build and install commands: leave the defaults (Vercel installs from the
workspace root; `apps/web`'s build script builds the contracts first).

5.3 **Environment variables** (scope: Production and Preview):

| Variable                             | Value                                                                                                                            |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `ENABLE_EXPERIMENTAL_COREPACK`       | `1` (uses pnpm 11 from `packageManager`; without it Vercel picks pnpm 9/10 from the lockfile and the install fails on `engines`) |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`  | Clerk publishable key (4.1)                                                                                                      |
| `CLERK_SECRET_KEY`                   | Clerk secret key (4.1)                                                                                                           |
| `NEXT_PUBLIC_CLERK_KEYLESS_DISABLED` | `1`                                                                                                                              |
| `NEXT_PUBLIC_API_URL`                | **API** address: `https://marketing-os-staging-api.onrender.com`                                                                 |
| `NEXT_PUBLIC_API_MOCKS`              | empty                                                                                                                            |

5.4 Deploy. Note the production address of the project (Settings > Domains): this is the **WEB
URL**. Done 17 Dec 2026: `https://marketing-os-staging-ten.vercel.app` (Vercel added `-ten`
because `marketing-os-staging.vercel.app` was taken).

5.5 Deployment Protection: leave Vercel's default (protects preview deployments only). The WEB URL
must open without a Vercel login.

## 6. Render (API, worker, Key Value) from the Blueprint (pending: Render card)

Before: a payment method on the Render account (paid API and worker plans), and step 2 done.
`main` must have green CI (the services deploy only when checks pass).

6.1 Render > **New > Blueprint** > connect GitHub > repository `marketing-os`.

6.2 **Branch: `main`** (Week 1 plan: "Deploy staging from main"). **Blueprint path:
`infra/render.yaml`**. Blueprint name `marketing-os-staging`.

6.3 Render lists: web service `marketing-os-staging-api`, background worker
`marketing-os-staging-worker`, Key Value `marketing-os-staging-kv`, environment group
`marketing-os-staging-shared`. Check the region is **Singapore** for all three and the plans
(`0.5c-512mb` for API and worker, **`free` Key Value: staging only**). A payment method is needed.

6.4 Render asks for every `sync: false` variable, **on both the API and the worker** (same values):

| Variable                                                                                            | Value (where it comes from)                                                                           | Empty allowed?                                              |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `DATABASE_URL`                                                                                      | Step 1.6, transaction pooler string                                                                   | no                                                          |
| `DIRECT_URL`                                                                                        | Step 1.6, session pooler string: the API migrates with it, the worker only reads whether that is done | no                                                          |
| `VAULT_MASTER_KEYS`                                                                                 | Step 2                                                                                                | no                                                          |
| `CLERK_SECRET_KEY`                                                                                  | Step 4.1                                                                                              | no                                                          |
| `CORS_ORIGINS`                                                                                      | WEB URL from step 5.4: `https://marketing-os-staging-ten.vercel.app`                                  | no                                                          |
| `WEB_APP_URL`                                                                                       | the same WEB URL (links in invitation emails)                                                         | no                                                          |
| `RESEND_API_KEY`                                                                                    | Step 3.1                                                                                              | no                                                          |
| `OPENAI_API_KEY`                                                                                    | Our **staging** OpenAI project's key, when it exists                                                  | yes: fake AI                                                |
| `SENTRY_DSN`                                                                                        | Leave empty until the Sentry project exists (section 9)                                               | yes                                                         |
| `META_APP_ID`, `META_APP_SECRET`, `META_LOGIN_CONFIG_ID`                                            | The Meta app dashboard; all three or none                                                             | yes: Facebook routes answer 503                             |
| `META_WEBHOOK_VERIFY_TOKEN`                                                                         | API only: a long random text, also typed into the Meta app                                            | yes: no webhooks                                            |
| `STORAGE_ENDPOINT`, `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`, `STORAGE_PUBLIC_BASE_URL` | Section 10                                                                                            | yes, until the R2 account exists: leave out all `STORAGE_*` |

`META_PUBLISH_ENABLED` (worker): leave it empty; section 11 says when to switch it on.
Every variable, with what happens when it is missing: [ops/environment.md](ops/environment.md).

Set by the file, nothing to enter: `APP_ENV=staging`, `NODE_ENV=production`, `LOG_LEVEL=info`,
`TRUST_PROXY_HOPS=1`, `EMAIL_PROVIDER=resend`, `EMAIL_FROM`, `VAULT_ACTIVE_KEY_VERSION=v1`,
`API_PORT=10000`, `FORWARDER_MODE=off`, `REDIS_URL` (from Key Value).

6.5 **Apply**. Render creates Key Value, then builds both services. In the API's **Events / Logs**:
build → **pre-deploy** (`prisma migrate deploy`: "51 migrations found" (31 Dec 2026), "All migrations have been
successfully applied") → start ("API listening") → health check passes → "Live". The worker's pre-deploy step only
waits until those migrations are done (10 minutes at most), so its new code never runs on the old tables. It logs
"worker started" with `aiProvider: fake` (or `openai`).

If a service fails at start with "Invalid environment configuration", its log lists the variable
names (never values): fix that variable in the service's Environment tab and redeploy.

6.6 If the API address is not `https://marketing-os-staging-api.onrender.com`, note the real one:
it is the **API** address for steps 7 and 8.

6.7 Later changes to a `sync: false` value: the service's **Environment** tab (Blueprint syncs ignore
them). Change it on both services.

## 7. Vercel: final API address (pending: Render card)

7.1 Only if the API address differs from step 5.3: Vercel > project > Settings > Environment
Variables > `NEXT_PUBLIC_API_URL` = the API address > **Redeploy** (`NEXT_PUBLIC_*` values are
built into the app).

## 8. Smoke test (pending: Render card)

Developer A runs 8.1–8.3 from a terminal; 8.4 needs the API service's **Shell** tab on Render.

8.1 `curl -i <API>/api/v1/health` → 200 `{"status":"ok"}`, headers `X-Request-Id`,
`Strict-Transport-Security`, `Cache-Control: no-store`.

8.2 `curl -i <API>/api/v1/ready` → 200 with `database: ok`, `redis: ok`.

8.3 Open `<API>/api/v1/docs` (HTML) and `<API>/api/v1/openapi.json`.

8.4 Render > `marketing-os-staging-api` > **Shell**:

```sh
npx --yes pnpm@11.10.0 db:check-hosted
```

Expect "All checks passed": both connections use TLS, role `postgres` (bypassrls true, see D10),
`vector` in `extensions` and the cast works, all migrations applied and none failed, Data API roles
with 0 table privileges.

8.5 **Seed the test data** (same Shell; the emails from 4.4):

```sh
STAGING_TEST_USERS="owner=mos-owner+clerk_test@example.com,admin=mos-admin+clerk_test@example.com,editor=mos-editor+clerk_test@example.com,viewer=mos-viewer+clerk_test@example.com,ownerB=mos-owner-b+clerk_test@example.com" \
  npx --yes pnpm@11.10.0 staging:seed -- --confirm staging
```

It prints the IDs of Business A and B, the users and a pending approval. Put the IDs in
`docs/staging-handoff-dev-b.md` (not secret). Running it again reuses what exists.

8.6 In the browser (WEB URL): sign in as `owner` (code 424242) → Staging A is listed, members show
all four roles; the Approvals inbox has the Editor's pending broadcast; approve it → the activity
log shows `approval.approved`, `action.queued`, then `test.broadcast.sent` (worker).

8.7 **AI test job**: as `owner`, call `POST <API>/api/v1/businesses/<A>/ai/test` (from the web app or
with the session token) → 202 `{ jobId }`; `GET …/jobs/<jobId>` → `completed`; AI usage shows credits.

8.8 **Invitation email**: as `owner`, invite **your own Resend sign-in address** (role viewer) →
the email arrives from `onboarding@resend.dev` with a link to `<WEB URL>/invitations/accept#token=…`.
Inviting any other address: the email job fails with `VALIDATION_ERROR` in the worker log (expected).

8.9 **Logs**: Render > API and worker > Logs: search for `sk-`, `re_`, `sk_test_`, `token=`,
`#token`, `Bearer ` (outside `[Redacted]`) and the invitation link: **nothing** may appear.
Also check `clientIp` on "request completed" lines is your own public IP, not Render's
(trust proxy = 1 is right). If it shows a Render or Cloudflare address, tell Developer A.

8.10 Cleanup when needed: `npx --yes pnpm@11.10.0 staging:cleanup -- --confirm staging` (same
`STAGING_TEST_USERS`), then `staging:seed` again.

## 9. Sentry (later)

Staging starts without `SENTRY_DSN` (errors are only in Render's logs). **Create the Sentry project
right after this smoke test passes and before Week 2's Meta work** (the Week 1 plan's Day 7 task
asks for "Sentry events from both the API and the worker" on staging): one project `marketing-os-backend`
(platform Node.js), environments come from `APP_ENV`. Put its DSN into `SENTRY_DSN` on the API and
the worker (Environment tab), redeploy both, and switch on the alerts of
[ops/monitoring.md](ops/monitoring.md), section 1: one rule per line of that table.

## 10. Cloudflare R2 (object storage, pending: Cloudflare account)

Day 9 (D20, D21). Until this is done, staging runs without `STORAGE_ENDPOINT`: brochure uploads (and
later imports, exports and media) answer 503, everything else works.

1. Cloudflare dashboard → R2: create `growspark-staging-files-private`,
   `growspark-staging-media-public` and `growspark-staging-files-temp` (location hint: Asia-Pacific).
   Or run `pnpm instance:new --instance growspark --env staging --dry-run` to see every step
   (infra/scripts/instance.mjs; the dry run creates nothing).
2. On the public bucket only: Settings → Public access → enable the `r2.dev` development URL (D21:
   staging only; production gets `media.<platform-domain>`). Copy it into `STORAGE_PUBLIC_BASE_URL`.
3. On **all three** buckets: Settings → CORS policy → paste `infra/r2-cors.json` (local and staging web
   origins; add production's when its domain exists).
4. On `growspark-staging-files-temp` only: Settings → Object lifecycle rules → add three rules
   (docs/ops/cost-and-limits.md): prefix `exports/` delete after 1 day; prefix `imports/` delete after
   7 days; prefix `import-reports/` delete after 7 days. No rule on the other two buckets.
5. R2 → Manage API tokens → create a token with **Object Read & Write** on these three buckets only.
   Put its access key ID and secret into `STORAGE_ACCESS_KEY_ID` / `STORAGE_SECRET_ACCESS_KEY` on the
   API and the worker (secret, never in the repository), and the S3 endpoint
   `https://<account-id>.r2.cloudflarestorage.com` into `STORAGE_ENDPOINT`. `STORAGE_TEMP_BUCKET` is
   already in the Blueprint. Redeploy both.
6. Check: upload a brochure in the web app; the brochure reaches `ready`. Start a contact export; its
   download link works. Then run `docs/developer-b/media-storage-verification.md` section 2 (Dev B).

## 11. Publishing campaigns to Meta: the controlled test (day 19, D29; checklist of day 21)

**This can spend real money. It is not possible yet:** there is no Meta app, and staging has no API or worker. Publishing
needs two switches, and both are off by default. Switch them on only for GrowSpark's own business, for the test, with
somebody watching Ads Manager.

Two rounds. Round 2 starts only when round 1 is complete.

| Round | Ad account                 | Shows ads | Can charge | What it proves                                                  |
| ----- | -------------------------- | --------- | ---------- | --------------------------------------------------------------- |
| 1     | A Meta **sandbox** account | no        | no         | Everything is made, paused, changed and deleted as we recorded  |
| 2     | GrowSpark's real account   | yes       | **yes**    | A real lead reaches contacts, and our numbers equal Ads Manager |

### People

- **Operator** (Developer A): works in Marketing OS and on Render.
- **Watcher** (a second person, with GrowSpark's Ads Manager open the whole time): says what Meta shows, and **may stop the
  test at any moment** by switching the campaign off in Ads Manager, without asking.
- **Approver** (Raja): agrees to the budget, the offer, the image and the dates in writing before round 2.

### Before round 1

- [ ] The Meta app exists with the values of D23 on the API and the worker; GrowSpark is connected (Connected accounts).
- [ ] `https://<api host>/ready` answers OK, and the worker runs: it is what talks to Meta.
- [ ] The Page receives leads, and Meta's handshake with the webhook succeeded (D23, day 16 list).
- [ ] Both switches are off: `META_PUBLISH_ENABLED` on the worker, and the business (`meta:publish` without `--on` shows it).
- [ ] The sandbox ad account is made in the Meta app (Marketing API → Tools) and chosen in Connected accounts.
- [ ] A sheet to write in is open: time, step, what we saw, what Ads Manager showed, screenshot, `X-Request-Id`.

### How to switch publishing on

1. **Platform:** Render → worker → Environment: `META_PUBLISH_ENABLED` = `true`, save, let it redeploy. The API does
   not need it.
2. **Business:** Render → worker → Shell, with the business ID from the web address (`/b/<business ID>`):

```sh
npx --yes pnpm@11.10.0 meta:publish --business <business ID>          # shows the switch, changes nothing
npx --yes pnpm@11.10.0 meta:publish --business <business ID> --on
```

A campaign that already stopped as "Publishing is switched off for this workspace" goes on with **Retry**.

### How to switch it off

1. `npx --yes pnpm@11.10.0 meta:publish --business <business ID> --off`. Works at once, also on a publish under way.
2. Render → worker → `META_PUBLISH_ENABLED` = `false`, save, let it redeploy.

**Switching off does not pause campaigns that already run.** Pause those first.

### How to stop everything

1. Marketing OS → Meta Ads → **Pause all campaigns** (Owner or Admin). It works with both switches off (D30).
2. The watcher checks in Ads Manager that each campaign is off, and switches off by hand any that is not.
3. The campaigns are now **on hold** (D31): only an Owner or Admin can resume them.

### Round 1: the sandbox

- [ ] Set a small monthly spend limit for the sandbox account in Marketing OS.
- [ ] Switch publishing on (platform and business).
- [ ] Submit a campaign with an instant form, a small daily budget and **a start date tomorrow**. In Ads Manager: campaign, ad set
      and ad exist **once**, all paused; name, budget, places, ages, form and Page are the ones we show.
- [ ] As an Editor, submit a second one and approve it as Owner. Then change a draft that waits for approval, and approve
      it: refused with "changed since it was sent".
- [ ] Scheduled Tasks → Run now: the first campaign is switched on, in Ads Manager too.
- [ ] Pause, resume, change the budget by 10 %. Ads Manager shows each within a minute.
- [ ] Rename it and change its budget **in Ads Manager**: Marketing OS takes both over within the hour.
- [ ] Pause all: every campaign off, all on hold, an Editor cannot resume, the Owner can.
- [ ] Stop the worker while a campaign is being made, start it again: it goes on, and nothing exists twice.
- [ ] Delete what was created for one campaign: it is gone in Ads Manager.
- [ ] Go through "To confirm live" of D26, D28, D29 and D30 as far as a sandbox can show it. One list with all points:
      `docs/week-3-summary.md`, section 7.
- [ ] Switch publishing off (both).

**Stop and do not start round 2 if** anything exists twice, runs when it should be paused, has another budget than we
show, or does not stop when paused.

### Round 2: GrowSpark's real ad account

- [ ] Raja's written yes: total amount, offer, image, places, first and last day.
- [ ] **First, in Meta:** Ads Manager → Billing → **account spending limit**, a little above the test budget. This is the one limit
      that holds even if everything of ours fails. The watcher confirms it with a screenshot.
- [ ] In Marketing OS: choose the real ad account, and set the monthly spend limit to the test budget.
- [ ] The Privacy Policy linked in the lead form is GrowSpark's own and is live.
- [ ] Switch publishing on (platform and business).
- [ ] Submit with the smallest daily budget Meta allows for the goal, a start tomorrow morning and an **end date**. The watcher
      checks everything in Ads Manager while it is still paused.
- [ ] It starts. Write down when Meta finished its review, and what the ad looks like on a phone.
- [ ] Send one lead with Meta's Lead Ads Testing Tool, then one by hand from the real ad. Each appears in Leads within a
      minute, makes one contact with the right consent, and alerts the team.
- [ ] After a few hours and after one day: spend, impressions, reach, clicks and leads on our dashboard and in Ads Manager, side
      by side for the same day. Try Explain on one number.
- [ ] Pause it. The watcher confirms it is off and that spending stopped.
- [ ] Switch publishing off (both). Leave the account spending limit in Meta where it is.
- [ ] A week later: compare the days once more. Meta corrects numbers afterwards, and we read the last 7 days every night.

### What to record

Put it into `docs/week-3-summary.md`, section 7, and the matching decision (D23, D26, D28 to D31):

- For every "to confirm live" point: right, or what Meta really does.
- The IDs of what was made, the times of submit, approve, made, switched on, reviewed, first lead, paused.
- How long a lead took from the form to the contact.
- The money: what Ads Manager says was spent and what we say.
- Meta's usage headers (`X-Ad-Account-Usage`, `X-Business-Use-Case-Usage`, `X-App-Usage`) at the end of the day, and any call that
  was refused, with its code and `fbtrace_id`.
- Screenshots without names, phone numbers or email addresses of people. Never a token.

Locally: `META_PUBLISH_ENABLED=true` in `.env`, restart the worker, and `pnpm meta:publish --business <business ID> --on`.

## 12. Customer websites (Week 4, Developer B)

What the website module needs on each client instance. None of it is set up yet.

| What                         | Where                                                                                                                                                          | Who does it                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `sites-published` bucket     | Cloudflare R2, next to the three buckets of section 10; `STORAGE_SITES_BUCKET` on the API and worker                                                           | Developer A                     |
| The renderer's read-only key | An R2 token that can only read `sites-published`: `SITES_READ_ACCESS_KEY_ID`, `SITES_READ_SECRET_ACCESS_KEY` on the sites Vercel project only, never on Render | Developer A                     |
| Sites Vercel project         | A second Vercel project, root directory `apps/sites`, with `STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_SITES_BUCKET` and the read-only key                  | Developer A, Developer B checks |
| Wildcard domain              | `*.{SITES_PLATFORM_DOMAIN}` on the sites project. Vercel needs its nameservers (or delegated verification) for the wildcard certificate                        | Developer A                     |
| Asset address                | `SITES_ASSET_ORIGIN` at build time, for domains in folder mode                                                                                                 | Developer A                     |
| Vercel API for domains       | `VERCEL_API_TOKEN`, `VERCEL_SITES_PROJECT_ID`, `VERCEL_TEAM_ID` on the API and worker                                                                          | Developer A                     |
| Where forms post             | `SITES_API_ORIGIN` on the worker (written into published sites)                                                                                                | Developer A                     |
| Form start tokens            | `FORMS_TOKEN_SECRET` on the API: 32 random characters or more, one per environment                                                                             | Developer A                     |

Checks after setting it up:

1. Publish a test site and open its free address: the page loads, and its HTML has a `nonce` on every `<script>`.
2. Stop the API on staging and open the site again: it still loads (it reads only `sites-published`).
3. Send the site's contact form: the contact appears with its consent and UTM tags. With the API stopped, the form says to
   try again, and nothing is lost silently.
4. Try the renderer's key against another bucket: it is refused.
5. GrowSpark's real domain goes live only after Raja approves it in the Approvals inbox.

## Manual steps (for the client-instance script, Week 2)

| #   | Step                                                                       | Automatable?                                   |
| --- | -------------------------------------------------------------------------- | ---------------------------------------------- |
| 1   | Supabase project, region, password, Data API off, pgvector in `extensions` | Partly (Supabase Management API)               |
| 2   | Check CA fingerprint, enforce SSL                                          | Partly                                         |
| 3   | Build `DATABASE_URL` / `DIRECT_URL`                                        | Yes (from project ref, region, password)       |
| 4   | Generate the vault key, store in password manager                          | Yes (script prints once into the secret store) |
| 5   | Resend key (per instance; later a verified domain)                         | Partly (Resend API)                            |
| 6   | Clerk instance keys; `CORS_ORIGINS` = web address                          | Manual (Clerk dashboard)                       |
| 7   | Vercel project, root directory, env vars, Corepack                         | Yes (Vercel API / CLI)                         |
| 8   | Render Blueprint, branch, `sync: false` values on both services            | Partly (Render API for env vars)               |
| 9   | Final API address into Vercel, redeploy                                    | Yes                                            |
| 10  | Smoke test: health, ready, `db:check-hosted`, seed (staging only), logs    | Yes (script)                                   |
| 11  | Sentry project, DSN, alert rules                                           | Partly                                         |
| 12  | `sites-published` bucket and the renderer's read-only R2 token (§12)       | Partly (Cloudflare API)                        |
| 13  | Sites Vercel project, wildcard domain, `SITES_*` and `VERCEL_*` (§12)      | Partly (Vercel API / CLI)                      |
| 14  | `FORMS_TOKEN_SECRET` on the API (§12)                                      | Yes (script prints once into the secret store) |
