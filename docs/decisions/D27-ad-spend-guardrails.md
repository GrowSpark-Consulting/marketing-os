# D27: Ad spend guardrails: the settings and their defaults

**Status:** Decided, 27 Dec 2026 (Week 3, day 17, Developer A). **The numbers wait for Raja's
confirmation.** This is the Week 3 Backend Plan's decision "D15" (the repo already used that number).
Implements V1 plan 3.1 and 9.7. The gateway enforces these rules from day 18; today the campaign drafts
are checked against the cap (D26).

## The three rules

| Rule                                                                 | Business setting (`business_settings`)  | Default                |
| -------------------------------------------------------------------- | --------------------------------------- | ---------------------- |
| A monthly ad spend cap must be set before the first publish          | `ads.monthly_spend_cap`                 | none: publishing waits |
| Changing a budget by more than this in a day needs approval          | `ads.daily_budget_change_limit_percent` | 20                     |
| In Assist mode, every change the AI proposes to an ad needs approval | `ads.assist_changes_need_approval`      | true                   |

- **The cap** is money: `{ "amountMinor": 5000000, "currency": "INR" }` is ₹50,000 a calendar month. It
  should be in the ad account's currency, because Meta bills in it.
- **The defaults are data, not code** (CLAUDE.md rule 7). New businesses copy them from the platform
  setting `business.default_settings`; the day 17 migration gave the existing businesses the same rows.
  To change a default: update that platform setting for new businesses, and `business_settings` for the
  existing ones.
- **A missing or unreadable value means the strict rule**: no cap set, 20 %, approval needed.

## How a draft is compared with the cap

A draft counts with the most it could spend in one calendar month of the ad account's timezone:

- a daily budget × the most days it runs in one month (31 with no end date);
- a lifetime budget, shared evenly over its days, for the month with the most of them.

More than the cap is an error on `budget`. No cap yet, or a cap in another currency, is a warning. Only
the draft itself is compared today; adding up all campaigns belongs to the gateway (day 18).

## Open

- **Raja:** confirm 20 % and "every AI change needs approval in Assist mode", and what a sensible first
  cap to suggest is.
- **Day 18:** a settings route and screen for the cap (Owner and Admin). Until then it can only be set
  in the database.
