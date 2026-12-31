# Monitoring: what tells whom, and when

Written on 31 Dec 2026 (Week 10) by Developer A. **None of it is switched on yet:** there is no Sentry project and no Render
service. Section 1 is the list to work through on the day they exist; the code already sends what it needs.

"Dev A" is Developer A. **A second person must be named before go-live:** on Sentry's free plan only one person has an account.

## 1. Alerts to switch on

| What is wrong                             | How we hear of it                                                                | Threshold                                     | Who         | First thing to do                                             |
| ----------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------- | ----------- | ------------------------------------------------------------- |
| The API is down                           | An uptime check of `<API>/api/v1/ready` (also fails when database or Redis does) | 2 failed checks in a row, every minute        | Dev A, Raja | Render → API → Logs                                           |
| **The worker is dead**, or a deploy fails | Render → Settings → Notifications (email or Slack)                               | Every failure                                 | Dev A, Raja | Render → worker → Logs, then "Restart"                        |
| Events do not leave the database          | Sentry `alert=outbox_behind`                                                     | The oldest waits longer than 5 minutes        | Dev A       | Is Redis up? Then the worker's log                            |
| Jobs do not start                         | Sentry `alert=queue_behind` (`where`: the queue)                                 | The oldest waits longer than 10 minutes       | Dev A       | "queue depth" in the worker's log: one long job, or too many? |
| Redis or the database cannot be read      | Sentry `alert=backlog_not_readable`                                              | Two looks in a row (10 minutes)               | Dev A       | Render Key Value, Supabase status page                        |
| One event cannot be queued                | Sentry `alert=outbox_event_stuck`                                                | Every one                                     | Dev A       | A bug: the job's name is in the report. The others go on      |
| A job brings the worker down              | Sentry `alert=job_crashed_worker`                                                | Every one (after its third crash)             | Dev A       | Usually memory: look at the worker's memory graph             |
| An event was given up ("dead letter")     | Sentry, "event given up"; list: `pnpm events:failed`                             | Every one                                     | Dev A       | Fix the cause, then `--retry` (`docs/events/README.md`)       |
| Meta's events do not reach a client       | List: `pnpm forwarder:failed` (hub only)                                         | Look once a week                              | Dev A       | `infra/new-instance.md`, step 10                              |
| OpenAI refuses our account                | Sentry `alert=ai_account`                                                        | Every one                                     | Dev A, Raja | Pay or raise the limit, then `pnpm ai:resume`                 |
| A wrong AI model or setting               | Sentry `alert=ai_configuration`                                                  | Every one                                     | Dev A       | `platform_settings`                                           |
| AI was used and not counted               | Sentry `alert=ai_usage_not_recorded`, `ai_event_failed`                          | Every one                                     | Dev A       | The client's credits are too high by this much                |
| Any other error                           | Sentry, "a new issue"                                                            | Every new one; and more than 50 in one hour   | Dev A       | Read it; it holds no customer data                            |
| OpenAI costs                              | OpenAI → project → Limits → alerts                                               | 50 % and 80 % of the month's limit, hard stop | Raja, Dev A | Which client? AI usage per business                           |
| Database, storage, Redis full             | Supabase, Cloudflare and Render usage pages                                      | Look every month: 70 %                        | Dev A       | [cost-and-limits.md](cost-and-limits.md)                      |

**In Sentry:** one project `marketing-os-backend`, one alert rule per line above, all by email: "when an event has the tag
`alert` equal to …". The free plan holds 5,000 errors a month; every report above comes once, or once an hour, on purpose.

**What this does not see:** a worker that runs but whose timers stand still. Sentry's cron monitors or a "dead man's switch"
would. Not built: what they cost on our plan could not be confirmed. Look at it again when the Sentry project exists.

## 2. What the client's own people hear of (in the app, already working)

| What                                                | Who            | When                                                              |
| --------------------------------------------------- | -------------- | ----------------------------------------------------------------- |
| Facebook connection needs a reconnect, or soon will | Owners         | When any call finds out, and every day. Since Week 10 always once |
| A new lead, and one nobody has called               | Owners, Admins | At once; the reminder after the time in the settings              |
| No leads although a campaign runs                   | Owners, Admins | After 24 hours (a setting)                                        |
| Monthly ad limit                                    | Owners         | 80 %, 90 %, and 100 % when everything is paused                   |
| AI credits                                          | Owners, Admins | 80 % and 100 %                                                    |
| An ad account cannot run ads; an ad was rejected    | Owners, Admins | Within 15 minutes                                                 |

## 3. The reply-time number

How long a new lead waits for our first message is on the main dashboard of each business. Nothing is sent before WhatsApp
or email is connected, so there is **no alert on it yet**. When it is: a median above 60 seconds on a day with 5 leads or more
is worth a look, and usually means `queue_behind`.

## 4. Every Monday, ten minutes (Dev A)

1. Sentry: anything new, anything that keeps coming back.
2. The worker's log, "queue depth": `failed` should not grow; `waiting` should be near 0.
3. In the API Shell: `pnpm events:failed`; on the hub also `pnpm forwarder:failed`.
4. OpenAI usage against the month's limit.
5. Supabase: is yesterday's backup there? Four times a year a rehearsal: [backup-and-restore.md](backup-and-restore.md).

## Sources (31 Dec 2026)

- Render sends email or Slack when a deploy fails or a service becomes unhealthy: <https://render.com/docs/notifications>
- OpenAI: an alert only tells, a hard limit stops calls with 429 (slightly late): <https://developers.openai.com/api/docs/guides/spend-limits>
- Sentry's free plan has one user: <https://sentry.io/pricing/>. The 5,000 errors: [cost-and-limits.md](cost-and-limits.md)
