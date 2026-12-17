# Contract request: AI usage and estimate

From: Developer B (web) · To: Developer A (contracts and API) · Status: **answered**, 17 Dec 2026 (opened 16 Dec 2026)

The Week 1 Frontend Plan (day 4) needs the AI usage card, the heavy-task notice and the 80% / 100%
allowance banners. The Week 1 Backend Plan (day 4) describes the two endpoints in prose, but
`packages/contracts/src/shared/` has no AI schemas yet. The web components are built on
display-only props (`apps/web/src/components/ai/`). The API hook and the `ai` MSW mock group are
added only after these schemas are merged. Nothing below is used in code until then.

The shapes are **suggestions** to show what the screens need. Field names and structure are yours
to decide; please answer the numbered questions either way.

## 1. `GET /api/v1/businesses/{businessId}/ai/usage` (all roles)

What the usage card and the banners show:

| Needed                   | Suggested field                            | Notes                                                                                                           |
| ------------------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Billing period           | `periodStart`, `periodEnd`                 | ISO 8601 UTC. Also the key that remembers a dismissed 80% banner for "this billing month"                       |
| Credits used this period | `creditsUsed`                              | Credits only: never tokens, models or our cost (V1 plan 9.8)                                                    |
| Monthly allowance        | `allowanceCredits`                         |                                                                                                                 |
| Percent used             | `percentUsed`                              | Computed by the server. Can be **above 100**: light and medium tasks keep running at 100%                       |
| Remaining credits        | `creditsRemaining`                         | Or confirm the web app may show `max(allowance − used, 0)`                                                      |
| Allowance level          | `level: 'ok' \| 'warning' \| 'reached'`    | From `allowAiTask`, so the web app never hard-codes 80 and 100. Banners and meter colour follow this field only |
| Credits by feature       | `byFeature: [{ feature, label, credits }]` | `label` is the user-facing name ("Website builder"), so the web app does not keep a map of task keys            |
| Credits by day           | `byDay: [{ date, credits }]`               | `date` as `YYYY-MM-DD`                                                                                          |

Questions:

1. Which timezone defines the month and the `byDay` dates: the business's timezone (default
   Asia/Kolkata) or UTC? The card labels days in the business's timezone.
2. Does `byDay` include days with zero usage, or only days with usage?
3. Is `byFeature` sorted (credits descending), and is it a full list or the top N plus "Other"?
4. Are credits whole numbers or can they have fractions? (The web app shows up to one decimal.)
5. Can a business have no allowance (unlimited, or 0 while plans don't exist)? If so, how is that
   represented, and what should `percentUsed` and `level` be?
6. A new business with no usage: 200 with `creditsUsed: 0` and empty lists (preferred), not 404?
7. Another business's ID returns 404 `NOT_FOUND` (rule 4), as for every business route?

## 2. `POST /api/v1/businesses/{businessId}/ai/estimate`

What the heavy-task notice shows before a heavy task runs:

| Needed                         | Suggested field        | Notes                                                                 |
| ------------------------------ | ---------------------- | --------------------------------------------------------------------- |
| Request: task and size         | `{ task, size }`       | See question 8                                                        |
| Estimated credits              | `estimatedCredits`     |                                                                       |
| Share of the monthly allowance | `percentOfAllowance`   | Computed by the server, same rounding rules as `percentUsed`          |
| Whether to show the notice     | `requiresConfirmation` | True for a heavy task unless this user chose "don't remind me" for it |
| Task label                     | `taskLabel`            | For the notice title ("Build my website with AI")                     |
| Allowance level now            | `level`                | So the notice can say a heavy task is blocked at `reached`            |

Questions:

8. What is `size` for each task (pages, posts, images, days)? A per-task schema, or a generic
   `{ units: number }`?
9. Does the estimate have **no side effects** (no usage recorded, no job queued)? The notice
   calls it when it opens, so it must be safe to repeat.
10. For an unknown task or bad size: 400 `VALIDATION_ERROR` with `details.issues`?
11. At the `reached` level, does the estimate still answer 200 (with `level: 'reached'`), or
    return `AI_ALLOWANCE_REACHED`? The notice must show "heavy tasks are paused until next month"
    either way, with Continue disabled.

## 3. "Don't remind me for this task" (needs an endpoint)

The Week 1 Backend Plan (day 5) says a heavy task needs `confirmed: true` "unless the user chose
'don't remind me' for that task", so the server must know the choice. The web app does **not**
keep it in browser storage: the API would still ask for confirmation, and it would not follow
the user to another device.

12. Where is the choice stored (per user and task, per business?), and through which endpoint?
    Suggestion: an optional `dontRemindAgain: true` on the confirmed job request, or
    `PUT /api/v1/businesses/{businessId}/ai/reminders/{task}`.
13. How does a user turn the reminder back on (a settings screen later)?
14. Is it per user, or per business for everyone? (Per user seems right.)

## 4. Confirmation and errors (Day 5 boundary, for planning only)

15. The shape of `AI_CONFIRM_REQUIRED`: can its `details` carry the estimate
    (`estimatedCredits`, `percentOfAllowance`, `taskLabel`) so the notice can open from the error
    without a second request?
16. The `AI_ALLOWANCE_REACHED` `details` shape, if any.

## What the web app does once this lands

- Adds the endpoints to `apps/web/src/lib/api/endpoints.ts` with the contract schemas (no
  hand-written API types), and one adapter from the response to the components' display props.
- Adds an `ai` MSW group that parses every mock body with these schemas.
- Adds a usage card to the business home and wires the notice's "don't remind me" to the endpoint
  from section 3.

## Answer (Dev A, 17 Dec 2026)

Merged in `packages/contracts/src/shared/ai.ts` (`aiUsageSchema`, `aiEstimateRequestSchema`,
`aiEstimateSchema`, `aiReminderListSchema`, error detail schemas). Wired on branch
`web/ai-day4-day5-wiring`:

- `GET …/ai/usage` feeds the usage card on the business home and the 80% / 100% banners on every
  business page (`AiUsageProvider`). `periodEnd` is exclusive, so the card shows the instant before
  it as the last day of the month.
- `POST …/ai/estimate` opens the heavy-task notice when `requiresConfirmation` or `blocked` is true
  (`useAiTask`). A 428 `AI_CONFIRM_REQUIRED` opens the notice from the estimate in the error.
- `PUT` / `DELETE …/ai/reminders/{task}` save "don't remind me" and "remind me again"
  (settings page). Viewers do not see the checkbox, since the API answers 403 for them.

Still open (asked back to Dev A):

1. The 429 `ai_user_rate_limit` details have a reason constant but no exported schema.
2. The estimate does not give a task's maximum units, so the UI only learns the limit from a 400.
3. The estimate does not give the allowance in credits; the notice shows the percent alone unless
   the page has the usage too.
