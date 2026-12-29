# Cost and limits: the free plans we depend on

Checked against each provider's official pricing and limits pages on **23 Dec 2026**. Plans and
numbers change: re-check the linked page before relying on a number, and update this file when it
changes. Owner of this file: Developer A (both developers review).

## The guards already in the repository

| Guard                                         | Where                                                                                                                                                                                                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| One CI run per pull request                   | `.github/workflows/ci.yml` `concurrency`: see "How CI decides what to run" below. A new push to a pull request cancels its older run; runs on `main` are never cancelled.                                                                                    |
| Docs-only pull requests skip the heavy CI job | `ci.yml` job `changes`: on a pull request, when every file changed since the merge base is under `docs/` or ends in `.md`, the lint/test/build job is skipped (reported as success). Pushes to `main` always run everything. The secret scan always runs.    |
| CI never calls a real provider                | No repository secrets are read by `ci.yml`. Step "Refuse real provider keys" fails the build if `OPENAI_API_KEY`, `RESEND_API_KEY`, `SENTRY_DSN` or a `META_*` app setting is set, or if `EMAIL_PROVIDER` is not `log`. See "Real providers in tests" below. |
| Sentry errors are never sampled               | `packages/core/src/sentry.ts`: `sampleRate` 1.0 always. Only tracing is sampled: `SENTRY_TRACES_SAMPLE_RATE`, default 0.1 on staging and production, 0 locally and in CI. Noisy loops are left to Sentry's grouping and per-key rate limits.                 |
| Temporary files are deleted by our jobs       | Contact exports after 1 day, import files and error reports after 7 days (`CONTACT_EXPORT_FILE_KEPT_MS`, `CONTACT_IMPORT_FILES_KEPT_MS` in `packages/queue`). A bucket lifecycle rule as a backup is described below, with its current limitation.           |
| AI spend                                      | Per-business allowance and per-user rate limit in `packages/ai` (rule 20), plus the OpenAI project's hard spend limit (below).                                                                                                                               |

### How CI decides what to run (fixed 26 Dec 2026)

- **Pull requests**: one concurrency group per branch (`ci-pr-<ref>`), `cancel-in-progress: true`.
  A new push cancels the older run of the same pull request. The `changes` job compares the pull
  request head with its **merge base** (`git merge-base base head`), so only the pull request's own
  files count, not what `main` gained since. Only `docs/**` and `*.md` changed: the job "Lint,
  type-check, test, build" is skipped. GitHub reports a job skipped by its `if:` as **Success**
  under the same check name, so a required status check never hangs.
- **Pushes to `main`** (merges): one concurrency group **per commit** (`ci-push-<sha>`) and
  `cancel-in-progress: false`, and the full suite always runs. Why a group per commit: GitHub keeps
  at most one running and one pending run per group, and a newer run **cancels the pending one**
  even when `cancel-in-progress` is false. That is how the checks of #54, #55 and #56 were cancelled
  on 24 Dec when three merges landed within minutes; #58 (docs only) then compared itself only with
  #57 and skipped the suite, so those merges were never fully tested on `main` until this fix.
- **Fail-safe**: if the `changes` job fails, the heavy job runs anyway (it is never skipped because
  detection broke).
- **Secret scan** (gitleaks) runs on every pull request and every push, whatever changed.
- Cost: a docs-only pull request costs about 1 minute (detection + secret scan); a code pull request
  or a merge to `main` about 6–8 minutes. Merging often is fine; re-running green runs is not.

### Real providers in tests

- **OpenAI**: `createAiProvider` (packages/ai) returns the fake provider when `OPENAI_API_KEY` is not
  set and `APP_ENV` is `local` (CI runs as local). Only packages/ai may import `openai` (ESLint).
- **Resend**: `EMAIL_PROVIDER` defaults to `log` (prints instead of sending); `resend` needs
  `RESEND_API_KEY`, which CI never has.
- **Meta**: the connector (`packages/connectors/meta`) takes its `fetch` as a dependency; tests pass
  recorded-response fixtures. Its test setup replaces the global `fetch` with one that throws, so a
  test that forgets the fixture fails instead of calling Meta. `META_APP_SECRET` is never set in CI.

## Limits per provider

### Supabase (staging and production database), Free plan

| Limit                 | Free plan                                           |
| --------------------- | --------------------------------------------------- |
| Database size         | 500 MB per project                                  |
| Egress                | 5 GB (plus 5 GB cached egress)                      |
| File storage (unused) | 1 GB                                                |
| Active projects       | 2                                                   |
| Inactivity            | Project is **paused after 1 week** without activity |

- Usage: Supabase dashboard → Organization → **Usage** (`https://supabase.com/dashboard/org/_/usage`).
- Near the limit: delete old staging test data (`pnpm staging:cleanup`), check the largest tables
  (activity log, AI usage, contacts); a paused staging project is resumed from the dashboard (and
  the `/ready` check shows the database as down until then). Move to Pro before production traffic.
- Source: https://supabase.com/pricing, https://supabase.com/docs/guides/platform/billing-on-supabase

### Vercel (web app), Hobby plan

| Limit                     | Hobby             |
| ------------------------- | ----------------- |
| Fast Data Transfer        | 100 GB / month    |
| Fast Origin Transfer      | 10 GB / month     |
| Function invocations      | 1 million / month |
| Active CPU                | 4 hours / month   |
| Image transformations     | 5,000 / month     |
| Build time per deployment | 45 minutes        |

- Over the limit a Hobby team **can be paused** and usually waits 30 days; it does not resume on its
  own. Spend management exists only on Pro.
- Usage: Vercel dashboard → team → **Usage**.
- Near the limit: stop preview deployments for docs-only branches, check image transformations,
  move to Pro before production traffic (Hobby's fair-use rules are for personal projects).
- Source: https://vercel.com/pricing, https://vercel.com/docs/plans/hobby,
  https://vercel.com/docs/limits/fair-use-guidelines

### GitHub Actions (CI), private repository on GitHub Free

| Limit            | Free                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------ |
| Included usage   | **USD 12 / month** of compute (Linux 2-core is USD 0.006 / minute, so about 2,000 minutes) |
| Artifact storage | 500 MB (shared with GitHub Packages)                                                       |
| Cache storage    | 10 GB per repository                                                                       |

- Without a payment method, Actions stop when the included amount is used up; with one, extra use
  is billed unless a budget stops it.
- Our CI uses only `ubuntu-latest` (Windows runners cost more per minute; do not add them).
- Usage: GitHub → organization **Settings → Billing and licensing → Usage** (metered products).
- Near the limit: keep pushes to pull requests batched (each push is a run; the old run is
  cancelled), avoid re-running green runs, and set a budget of USD 0 so nothing is billed by surprise.
- Source: https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-actions/about-billing-for-github-actions

### Cloudflare R2 (files), free tier

| Limit                                         | Free tier (per month) |
| --------------------------------------------- | --------------------- |
| Storage (Standard)                            | 10 GB-month           |
| Class A operations (PUT, list, lifecycle set) | 1 million             |
| Class B operations (GET, HEAD)                | 10 million            |
| Egress                                        | free                  |

- Standard storage price changes from USD 0.015 to 0.0185 per GB-month (1 Jan 2027 for new
  accounts, 15 Mar 2027 for existing ones).
- Usage: Cloudflare dashboard → **R2 → Overview** (and each bucket's **Metrics**).
- Near the limit: check the media library (largest), make sure the clean-up jobs run (Module 6 /
  worker logs), and check the files-temp lifecycle rules below are in place.
- Source: https://developers.cloudflare.com/r2/pricing/

#### Lifecycle backup for temporary files (decided 26 Dec 2026)

Contact import uploads, import error reports and exports live in a separate bucket,
`<instance>-<env>-files-temp` (`STORAGE_TEMP_BUCKET`), with keys
`{area}/businesses/{businessId}/…` so each kind is a key prefix
(docs/api/storage-conventions.md section 3). Lifecycle rules on that bucket only:

| Prefix            | Expire after | Our job (first line)                                                    |
| ----------------- | ------------ | ----------------------------------------------------------------------- |
| `exports/`        | 1 day        | `contacts.export_cleanup`, 1 day; `contacts.file_cleanup`, 1 hour (D37) |
| `imports/`        | 7 days       | `contacts.import_cleanup`, 7 days                                       |
| `import-reports/` | 7 days       | `contacts.import_cleanup`, 7 days                                       |

- Locally and in CI: applied by `pnpm storage:setup` (run by `pnpm infra:up` and by CI); a storage
  integration test reads them back.
- R2: applied by the instance runbook (`infra/scripts/instance.mjs`, step "R2 buckets and lifecycle
  rules"); check in the dashboard under the bucket → **Settings → Object lifecycle rules**.
  R2 lifecycle deletions are not charged as operations; rules can take up to a day to act.
- files-private and media-public have no lifecycle rule: brochures and media must stay.

### Sentry (errors), Developer (free) plan

| Limit     | Developer plan           |
| --------- | ------------------------ |
| Errors    | 5,000 / month            |
| Spans     | 5 million / month        |
| Replays   | 50 / month (we use none) |
| Users     | 1                        |
| Retention | 30 days                  |

- Over quota, events are **not accepted** (dropped) until the month resets. Per-key rate limits:
  Project Settings → **Client Keys (DSN)**. Spike protection: Organization Settings → Spike Protection.
- We never lower `sampleRate` (errors); if a loop floods errors, fix the loop and rely on grouping
  and a per-key rate limit, not on sampling.
- Usage: Sentry → **Stats → Usage**, or Organization Settings → Subscription.
- Source: https://sentry.io/pricing/, https://docs.sentry.io/pricing/quotas/,
  https://docs.sentry.io/platforms/javascript/guides/node/configuration/options/

### Resend (email), Free plan

| Limit            | Free                                         |
| ---------------- | -------------------------------------------- |
| Emails per day   | **100**                                      |
| Emails per month | 3,000                                        |
| Domains          | 3                                            |
| API rate limit   | 10 requests / second per team (429 above it) |

- What sends email today: invitations, Owners' alerts for connected-account changes (connect,
  reconnect, disconnect, token health), and "items need your approval". A busy day of approvals on
  several businesses can reach 100.
- Usage: Resend → **Settings → Usage** (`https://resend.com/settings/usage`).
- Near the limit: turn approval emails off per business (`notifications.email_alerts`), or move to
  a paid plan before production.
- Source: https://resend.com/pricing, https://resend.com/docs/api-reference/introduction

### OpenAI (AI), our platform key per instance

| Item                     | Value                                                                                                                                                 |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Usage tiers              | Free (allowed regions) USD 100 / month; Tier 1 after USD 5 paid: USD 500 / month; higher tiers after more spend                                       |
| Project hard spend limit | Project settings → **Limits → Spend → Edit spend limit**, turn on "Enforce a hard limit" (requests then fail with 429 `project_spend_limit_exceeded`) |
| Alerts                   | Spend alerts notify only; they do not stop traffic                                                                                                    |

- Usage: https://platform.openai.com/settings/organization/usage; limits:
  https://platform.openai.com/settings/organization/limits.
- Each client instance has its own OpenAI project with its own hard limit (infra/new-instance.md).
- Near the limit: check the AI usage page per business (credits), lower allowances in
  `plans`/settings, raise the hard limit only with Raja's approval.
- Source: https://developers.openai.com/api/docs/guides/rate-limits,
  https://developers.openai.com/api/docs/guides/spend-limits

### Render (API, worker, Key Value)

Paid instances from the Render Blueprint (D8); not a free plan. Check the plan in `infra/render.yaml`
and the Render dashboard → **Billing**. Per instance (26 Dec 2026, https://render.com/pricing): API
and worker 0.5c-512mb USD 7 each, Key Value 256mb USD 10 (production), workspace Pro USD 25 flat for
the team. Full per-instance estimate: `pnpm instance:new -- --instance <name> --env production
--dry-run` and infra/new-instance.md "Estimated monthly cost".

### Meta (Graph and Marketing API)

Free. Limits are rate limits, not money: see the usage headers handled by `packages/connectors/meta`
(D23) and Meta's rate-limiting docs. Our app starts at "Limited access" (development tier) until
Meta grants full access.
