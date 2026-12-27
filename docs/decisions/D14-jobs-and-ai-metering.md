# D14: Background jobs, the outbox and AI metering

**Status:** Decided, 16 Dec 2026 (day 5, Developer A, with Nithisha's answers in the session).
Implements Week 1 plan day 5 and the AI part of day 4 (with the 14 Dec changes), V1 plan 4.3 and
9.8, CLAUDE.md rules 8, 16, 20 and 21.

## Jobs and the outbox

- **BullMQ 6 on ioredis**, queues `default` and `ai` (`packages/queue`). A job type (`jobType`) is shared by
  the producer and the worker; `defineJob` validates the payload with Zod, refuses a missing, deleted or
  suspended business (never retried), and runs the handler in the business's context (`ctx.db`, actor
  `system` or `ai`, the user who asked, the request's correlation ID).
- Every payload carries `businessId` and `correlationId`; payloads hold IDs and small settings only,
  never tokens, prompts or message text.
- **5 attempts, exponential backoff (2 s base)**. Client-side errors (4xx `AppError`, refusals) are final;
  outages and bugs are retried. BullMQ stores only an **error code** as the failure reason, never a
  message. Failed jobs are kept 30 days, completed jobs one day (at most 10,000).
- Jobs that must not run twice get a **deterministic job ID** (e.g. `email-invitation-<invitationId>`);
  all others get a UUID v7 (never BullMQ's counter).
- **Outbox**: code that changes data and needs a job writes an `outbox_events` row **in the same
  transaction** (`enqueueInTransaction`). The relay in the worker queues new rows every second and marks
  them sent. While Redis is down rows wait; nothing is lost. The relay is the **one documented
  cross-business read** (`@marketing-os/db/outbox-relay`, importable only by `apps/worker` and
  `packages/queue`). Approved narrow exceptions (26 Dec 2026 update), each guarded by ESLint and
  `packages/db/src/guards.test.ts` ("only the allowed folders may import …"):
  `@marketing-os/db/meta-callbacks` (apps/api and apps/worker; Meta's deauthorise and data-deletion
  callbacks name a Meta user, not a business, so it reads only `(business_id, id)` of matching Meta
  connections; each business is then handled by its own job in its own context; D23, approved on
  Day 13), `@marketing-os/db/meta-webhooks` (apps/api and apps/worker; Meta's lead webhook names a
  Page, not a business, so it reads only `business_id` of subscribed Page rows and claims a Page for
  one business under an advisory lock; each lead is then handled in that business's context; D23,
  approved on Day 16) and `@marketing-os/db/maintenance` (apps/worker; contact erase and the expired
  idempotency-key clean-up, Day 11).
- **Invitation tokens are minted at send time.** The outbox row holds only the invitation ID; the email
  job mints a new token, stores its hash and sends the link. A token therefore never sits in the
  database, the outbox, Redis or a log (outside a local machine). A retry mints a fresh token.
- **Email sender guard**: `EMAIL_PROVIDER=log` (writes emails to the log) is allowed only with
  `APP_ENV=local`. Staging and production refuse to start until a real sender (Resend) exists.

## AI: who pays, which model

- **We pay for AI with our own OpenAI account** (14 Dec). `OPENAI_API_KEY` is a platform secret in the
  environment, validated by the config (format `sk-…`, required outside local) and **read only inside
  `packages/ai`**; the config exposes only whether it is set. Never in the database or the vault, never
  logged or sent to Sentry; the SDK's own logging is off. Clients never add AI keys.
- **No key yet**: the fake provider (deterministic, no network) runs locally, in tests and **on staging
  until our key exists** (changed on day 7, 17 Dec 2026, so staging can start and run the test AI job);
  production refuses to start without the key. With the key set, the OpenAI provider is used with no
  code change.
- Modules call **task names** (`content.everyday`), never models. Model per task in `ai_model_defaults`
  (global data); a business may override it in its setting `ai.model_overrides`. Model IDs were copied
  from OpenAI's models page on 16 Dec 2026; no placeholders were needed.
- Only `packages/ai` may import the OpenAI SDK (ESLint guard).

## Credits and allowance

- Users see **credits**, never tokens, models or our cost.
- **1 credit = $0.001** of list price (platform setting `ai.credit_value`). Credits charged per call =
  `credits_per_unit × units` from `ai_feature_tiers`: light **1**, medium **10**, heavy **100** per
  request, page or post; images **50** per image. Whole numbers only.
- **Default allowance 100,000 credits a month** (platform setting `ai.default_monthly_allowance_credits`);
  a business may have its own (`ai.monthly_allowance_credits`, business setting; 0 means no AI). No
  "unlimited". The month runs in the **business's timezone**.
- Levels: `ok` below 80 %, `warning` from 80 %, `reached` from 100 %. At `reached`, **heavy tasks are
  refused** (402 `AI_ALLOWANCE_REACHED`); light and medium tasks and **revenue-critical work (instant lead
  replies) keep running**. The check runs before the call, so a running month can end slightly above 100 %.
- **Heavy-task notice**: a heavy task needs `confirmed: true` after the user saw the estimate
  (428 `AI_CONFIRM_REQUIRED`, details carry the estimate), unless that member chose **"don't remind me"**
  for that task (`ai_notice_preferences`, per member per business, per task; deleting it turns the
  notice back on).
- **Per-user AI rate limit** (`ai.user_rate_limit`, 60 per 10 minutes): counted when work is admitted for
  a signed-in user (`admit`, before queueing) and on direct calls for a user; not again inside the job.

## Usage records and cost

- One `ai_usage` row per **successful** call: task, tier, provider, model, input / cached / output tokens,
  images, audio seconds, units, credits, job ID, correlation ID, user. No prompts or outputs. Failed calls
  charge no credits. `RESTRICT` on delete (history, D11 item 5).
- **Our cost is stored in micro-USD** (`estimated_cost_micros` integer + `cost_currency = 'USD'`): an
  exception to rule 16's minor units, because one AI call costs fractions of a cent. Prices per model are
  data (`ai.model_prices`, micro-USD per million tokens or per minute).
- If the usage row cannot be written after a paid call, the call still succeeds and Sentry is alerted
  (`alert=ai_usage_not_recorded`): retrying would pay twice.

## Error codes (formally recorded 16 Dec 2026, day 6)

The one error format (CLAUDE.md rule 25) has exactly ten codes. Seven come from the Week 1 plan
(section 5), `SERVICE_UNAVAILABLE` from D9, and these two from the Week 1 plan's day 4–5 text, the
DEV-A plan (section 4) and this record:

| Code                   | HTTP | When                                                                                      | `details`                                                                       |
| ---------------------- | ---- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `AI_ALLOWANCE_REACHED` | 402  | A heavy AI task at 100 % of the monthly allowance (light, medium, revenue-critical run)   | `aiAllowanceReachedDetailsSchema`: `reason: "allowance_reached"`, task, credits |
| `AI_CONFIRM_REQUIRED`  | 428  | A heavy AI task sent without `confirmed: true`, unless the member chose "don't remind me" | `aiConfirmRequiredDetailsSchema`: `reason: "confirm_required"`, the estimate    |

Both are final for a job (never retried). **No other AI code exists**: AI paused is `SERVICE_UNAVAILABLE`
(503) with `details.reason = "ai_paused"`, and the per-user AI rate limit is `RATE_LIMITED` (429) with
`details.reason = "ai_user_rate_limit"` (details `aiRateLimitedDetailsSchema`: also
`retryAfterSeconds` ≥ 1, the same value as the `Retry-After` header; added 17 Dec). New situations get a `details.reason` on an existing code;
a new code needs a decision record like D9 and this section. The list lives in `ERROR_CODES`
(`packages/contracts/src/shared/api.ts`) and in CLAUDE.md "API conventions"; a contracts test pins it.

## Failures

- OpenAI rate limit, overload, timeout or network error (after the SDK's 2 retries) → **503
  `SERVICE_UNAVAILABLE`**; the job retries with backoff.
- OpenAI refusing **our account** (no credit, spend or usage limit, invalid or revoked key, no permission)
  → **AI is paused for the deployment**: platform setting `ai.paused`, the worker pauses the `ai` queue
  (jobs wait, they do not fail), our team is alerted through Sentry (`alert=ai_account`, never the client).
  Clients see 503 with `details.reason = 'ai_paused'` ("AI is paused, our team has been notified").
  After fixing the cause, **`pnpm ai:resume`** clears the flag and resumes the queue.
- An unknown model (data error) → 500 and a Sentry alert (`alert=ai_configuration`).

## Quality test

`pnpm ai:quality-test` (V1 plan 4.3) writes an ad, a blog intro, Tamil and Hindi posts and a WhatsApp
reply to `docs/ai-quality/` for Raja. It runs only with `OPENAI_API_KEY` set; otherwise it says so and
exits 0. Its calls are platform cost, not charged to a business.
