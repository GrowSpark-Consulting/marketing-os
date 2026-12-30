# Week 8: what Developer B can call, and what the main dashboard needs from the modules

Branch `week-8-main-dashboard`. Contracts: `packages/contracts/src/shared/main-dashboard.ts` and `metrics.ts`. What each number
means: `docs/metrics.md`. Decisions: D45 (numbers), D46 (dashboard).

Developer A builds the screen in `apps/web/src/app/b/[businessId]/` this week. You need sections 1 and 2.

## 1. New enum values: add them to your screens first

| Where                | New value                        | Show as                                                                                 |
| -------------------- | -------------------------------- | --------------------------------------------------------------------------------------- |
| `ACTIVITY_ACTIONS`   | `contacts.lead_response_changed` | "Changed how new leads are answered"; metadata `{ changes: { <field>: { from, to } } }` |
| `DOMAIN_EVENT_TYPES` | `module.metrics_reported`        | Not shown anywhere. For your modules, section 2                                         |

New lists of their own, used only by the main dashboard: `METRICS`, `METRIC_MODULES` (`website`, `messaging`, `social`),
`MODULE_METRICS`, `ATTRIBUTIONS`, `SMART_STEP_KINDS`, `FUNNEL_STEPS`, `META_BLOCK_STATUSES`.

## 2. Sending your module's daily numbers (Week 11)

One call, in the transaction that stores your own numbers. Your dashboard and the main dashboard then show the same.

```ts
import { reportModuleMetrics } from '@marketing-os/gateway';

await ctx.db.$transaction(async (tx) => {
  // … store your own numbers …
  await reportModuleMetrics(tx, {
    module: 'messaging', // website | messaging | social
    date: '2027-02-03', // a day in the business's timezone
    asOf: new Date().toISOString(), // when you counted
    metrics: [
      { key: 'sent', value: 120 },
      { key: 'replies', value: 14 },
      { key: 'spend', value: 4300, currency: 'INR' }, // money: minor units and its currency
    ],
  });
});
```

It becomes the event `module.metrics_reported` (version 1) through the outbox. No API route, no screen.

| Rule                     | Why                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `value` is the whole day | "14 replies today so far", never "one more reply". Send the day again and the new number takes the place of the old one                   |
| The newest `asOf` wins   | Repeats and late deliveries change nothing. Two reports with the same `asOf`: the first stays                                             |
| A key you leave out      | Keeps its number. Send `0` to correct a number to zero                                                                                    |
| Only keys on the list    | `docs/metrics.md`, "What the modules report". Anything else is refused at once, where you call it. Tell me which key you need             |
| No rates                 | Send opened and sent; the dashboard works out the rate                                                                                    |
| Two currencies           | Two entries with the same key. Never convert or add them                                                                                  |
| Numbers only             | No names, text or addresses. "Best page", "top post" and "best search query" stay on your own dashboards                                  |
| Not more than hourly     | Send today's numbers from a scheduled job (every hour is plenty), and the last 2–3 days again once a night, as late numbers still come in |

What happens on the main dashboard:

- The first report turns the module's block from "not set up yet" to its numbers. Nothing else has to be switched on.
- `website.visitors` and `social.engagements` join the funnel step "Visited or engaged", `social.reach` joins "People reached",
  and `messaging.replies` takes the place of "Contacted".
- `social.followers` is shown as of its last day; every other number is added up over the period.
- `link` of the block is null until your screen exists. Tell me its path and I add it.
- Do not send leads or customers: they come from Contacts. A form of your website becomes a lead through
  `contacts.fromWebsiteForm`, as now; `website.form_submissions` is shown in the website block only.

## 3. The dashboard's endpoints

| Call                                                                                           | Who                  | Answer                                                                          |
| ---------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------- |
| `GET /api/v1/businesses/{businessId}/dashboard?from=2027-01-01&to=2027-01-14&attribution=last` | Any member           | `mainDashboardSchema`. Without days: the last 30                                |
| `GET /api/v1/businesses/{businessId}/dashboard/actions`                                        | Any member           | `dashboardActionsSchema`: next steps, approvals, alerts, activity, credits      |
| `POST /api/v1/businesses/{businessId}/dashboard/explain`                                       | Owner, Admin, Editor | `dashboardExplanationSchema`. Uses AI credits, on a click only; Idempotency-Key |

- `money` has one entry per currency, the business's own first. Show them under each other, never as one sum.
- `value: null` with money means it cannot be worked out (no leads, no cost per lead): show "–", not 0.
- `change` is in percent of the period before; null when that was 0.
- The switch between last and first touch changes `leadFunnel` and `costPerCustomer` only. The totals stay the same.
- A campaign's leads are also in its source (`leadsOverTime`): never add the two kinds of lines.

`GET …/dashboard/summary` stays as it is. Three of its values are real now: `adSpendThisMonth`, `hasActivity` (also true with a
campaign and no contact) and the step `create_first_campaign`, which is done once there is a campaign.

## 4. How new leads are answered: settings

```
GET   /api/v1/businesses/{businessId}/lead-response/settings    any member
PATCH /api/v1/businesses/{businessId}/lead-response/settings    Owner, Admin; only what changes
{ "replyAgainAfterHours": 24, "remindAfterHours": 2, "quietHours": true }
```

- `replyAgainAfterHours`: the same person gets an instant reply at most once in this time.
- `remindAfterHours`: the team is reminded of a lead that is still New after this time.
- `quietHours`: the reminder waits until the business opens (Brain, opening hours). Nothing changes without opening hours. The
  instant reply to the customer and the "new lead" alert never wait.

## 5. The screen: what is left for you

The screen is in `apps/web/src/app/b/[businessId]/_dashboard/`. The shared shell is unchanged, and nothing in it has to change.

- **Mock mode:** add `...mainDashboardHandlers()` from `_dashboard/mock.ts` to `src/mocks/handlers.ts`. Without it the dashboard shows
  its error message in mock mode. The real API is not affected.
- **Contacts list:** read `?leadStatus=new` and `?leadStatus=customer` from the address. The next steps link there; until then the
  list opens unfiltered.
- **Settings:** a screen for section 4 (instant reply and reminder of new leads).
- **Optional:** the Explain dialog exists twice now, on the Meta dashboard and here. Moving one into the shared components is up to you.
