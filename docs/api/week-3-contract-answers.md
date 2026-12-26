# Week 3 contract notes (Developer A → Developer B)

## Day 15: scheduled-task registry API and ad account sync

26 Dec 2026, branch `day-15-registry-ad-accounts`. The contracts are the source of truth:
`packages/contracts/src/shared/scheduled-tasks.ts` (route list and rules in its header) and
`shared/connections.ts`. Decisions: D16 (gateway, item 11), D23 ("Day 15 results").

Every contract change is **additive and optional**, so existing mocks still parse. Fields to add to
your mocks when you use them: `system`, `pendingChange` and `includeSystem` (tasks);
`leadWebhookStatus` (Pages).

### 1. Scheduled tasks (Module 6; your Week 5 scheduling)

Routes, under `/api/v1/businesses/{businessId}/scheduled-tasks`:

| Route                       | Who                  | Answer                       |
| --------------------------- | -------------------- | ---------------------------- |
| `GET /`                     | any member           | `{ data, nextCursor }`       |
| `GET /{taskId}`             | any member           | the task                     |
| `POST /{taskId}/pause`      | Owner, Admin, Editor | 200 task                     |
| `POST /{taskId}/resume`     | Owner, Admin, Editor | 200 task, or 202 (see below) |
| `POST /{taskId}/reschedule` | Owner, Admin, Editor | 200 task, or 202             |
| `POST /{taskId}/cancel`     | Owner, Admin, Editor | 200 task                     |
| `POST /{taskId}/run-now`    | Owner, Admin, Editor | 200 task, or 202             |
| `POST /{taskId}/retry`      | Owner, Admin, Editor | 200 task, or 202             |

- **List.**
  - Filters: `module`, `status`, `createdBy` (`user` | `ai` | `system`), and `from` / `to` (UTC ISO
    without an offset, `[from, to)`, on the next run, or on the last run for finished tasks).
  - Paging: `cursor` and `limit` (default 20, max 100).
  - Order: soonest next run first; tasks with no next run come last, newest first.
  - System tasks (for example the daily Facebook check) are left out unless `includeSystem=true`.
    They have `system: true`; they can be viewed but not changed (409 `system_task`).
- **Bodies.**
  - Reschedule: `{ runAt, pattern? }`. `runAt` is a UTC ISO time in the future. `pattern` is only for
    a repeating task.
  - The other POSTs take no body (`{}` is fine; any field is 400).
  - Every POST accepts `Idempotency-Key`.
- **Allowed changes by status** (else 409 `invalid_state`, with `details.status` = the current
  status):

  | Change     | Allowed from              |
  | ---------- | ------------------------- |
  | pause      | scheduled                 |
  | resume     | paused                    |
  | reschedule | scheduled, paused         |
  | cancel     | scheduled, paused, failed |
  | run now    | scheduled, paused         |
  | retry      | failed                    |

  Cancelled and done are final.

- **Tasks that need approval** (`approval` is set, for example a post approved in the Approvals
  inbox, then scheduled):
  - For an Editor (or the AI outside its Autopilot limits), reschedule, run now and retry do not
    change the task yet. The answer is **202** with the unchanged task and
    `pendingChange: { approvalId, change, runAt }`. Show it as "Waiting for approval". The request
    appears in the Approvals inbox with `actionType: 'scheduled_task.change'` and the title
    "Move: …", "Run now: …" or "Run again: …". Approving it applies the change.
  - For an Owner or Admin, the change is self-approved: 200.
  - While the task's own approval or a change is pending, reschedule, run now and retry answer 409
    `approval_pending`.
  - Pause and cancel never need approval.
  - Resume keeps the approved time. If that time passed while the task was paused, resume is a run
    now, with the same rules.
- **Double clicks are safe.** A second run now answers 200 with the same task and adds no new run;
  the task runs once. The other changes answer 409 `invalid_state` on the second click.
- **Errors (400).** `runAt` in the past is 400 on `runAt` (`not_in_future`); `pattern` on a one-off
  task is 400 on `pattern` (`not_repeating`).
- **Times.** All times are UTC. `timezone` is the business's timezone at the last schedule or
  reschedule: show the run time in it.
- **Activity actions** (entity `scheduled_task`): `scheduled_task.paused`, `.resumed`,
  `.rescheduled` (metadata `runAt` and `previousRunAt`), `.cancelled`, `.run_now`, `.retried`. When a
  change went through approval, its entry carries `approvalId` or `selfApproved`.
- **Server-side scheduling** (whoever writes the module's job): use
  `scheduleTask(tx, job, payload, { runAt, module, title, approvalId? })` from
  `@marketing-os/queue`. Pass `approvalId` when the work was approved, so the registry keeps its
  approval rules. Every job queued this way names its task (`scheduledTaskId`), and the worker runs
  only the task's current job. After pause, reschedule or run now, an old job does nothing.

### 2. Ad accounts and Pages (blocker 7)

- **The daily check now runs the same sync as "Refresh accounts".** It updates status, spend cap,
  amount spent, Pixel health, linked Pages, `canRunAds` / `cannotRunReason` / `metaReasonText` /
  `nextStep` and `lastCheckedAt`. The fields are the day 13 ones; nothing new on the ad account.
  `syncing` is true only for a Refresh, not for the daily check.
- **Defaults.** A default ad account or Page that can no longer be used is cleared by a Refresh or
  the daily check. The activity entry is `meta.defaults_changed` (cause `no_longer_usable`), and
  Owners get the notification `meta.default_cleared`.
- **Ad account status.** When an ad account's "can run ads" changes, it is logged as
  `meta.ad_account_status_changed` (entity `connected_asset`; metadata `externalId`, `canRunAds`,
  `cannotRunReason`, `from`). When a selected account can no longer run ads, Owners get one
  notification, `meta.ad_account_cannot_run` (entity `connected_asset`, link
  `/settings/connections`). It is sent only on the change, never repeated daily.
- **New on Page assets (optional):** `leadWebhookStatus`: `not_subscribed` | `subscribed` |
  `failed`. It stays `not_subscribed` until day 16 subscribes the lead webhook.
- **New notification types** (in `NOTIFICATION_TYPES`): `meta.ad_account_cannot_run` and
  `meta.default_cleared`.
- **Rate limits.** Meta's limits are now handled per ad account, so one busy ad account does not
  slow the others. When Meta's limit is reached, a Refresh is retried later by the worker. A call made
  directly by the API answers 503 `SERVICE_UNAVAILABLE` (reason `meta_rate_limited`) with
  `Retry-After`.
- **Blocker 7 status:** all three parts are done once this PR merges, so it can be closed:
  1. the daily re-check (this PR);
  2. one request line per ad account (this PR; a free Redis limiter, D23);
  3. `connect_facebook` reported as done once connected (already since day 14).
