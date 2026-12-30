# D27: Ad spend guardrails: the settings and their defaults

> **Week 6 (D39, decided 30 Dec 2026):** a raise by an Editor or the AI needs no approval only within **both** 20 % and ₹2,000 a
> day (each a setting). A cut by a person never needs approval. The rules below hold with these two changes.

**Status:** Decided, 27 Dec 2026 (Week 3, day 17, Developer A); enforced by the gateway since day 18.
**20 % a day is decided (30 Dec 2026, D39); the suggested limits wait for Raja's confirmation.** This is the Week 3 Backend Plan's decision "D15" (the repo
already used that number). Implements V1 plan 3.1 and 9.7.

## The three rules

| Rule                                                                                        | Business setting (`business_settings`)       | Default                |
| ------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------- |
| All campaigns of an ad account together stay within its monthly limit; none set, no publish | `ads.monthly_spend_cap:<Meta ad account ID>` | none: publishing waits |
| Raising a live budget by more than this in a day needs approval (with D39's ₹2,000)         | `ads.daily_budget_change_limit_percent`      | 20                     |
| In Assist mode, every change the AI proposes to an ad needs approval                        | `ads.assist_changes_need_approval`           | true                   |

- **The limit is per ad account, in that ad account's currency** (decided for day 18). Nothing is ever
  converted. Value: `{ "amountMinor": 5000000, "currency": "INR", "setAt", "setByUserId" }` is ₹50,000 a
  calendar month. It is keyed by Meta's ID, so disconnecting and connecting again keeps it. This replaces
  the single `ads.monthly_spend_cap` of day 17, which no route ever wrote.
- **Who sets it:** Owner and Admin, in the app: `PUT …/connections/meta/ad-accounts/{id}/spend-limit`
  (contracts `shared/ad-spend.ts`), logged as `ads.spend_limit_changed`. Every member can read it. Never
  the AI or a job: they would be raising their own limit.
- **The other two defaults are data, not code** (CLAUDE.md rule 7). New businesses copy them from the
  platform setting `business.default_settings`; the day 17 migration gave the existing businesses the same
  rows. To change a default: update that platform setting for new businesses, and `business_settings` for
  the existing ones.
- **A missing or unreadable value means the strict rule**: no limit set, 20 %, approval needed. A limit in
  another currency than the ad account's counts as not set.

## The suggested limit

`suggestion` starts from the onboarding answer "monthly ad budget", at the **top** of the range, so the
client's own plan fits in it. It is only a value to start from: nothing is set until an Owner or Admin
saves it.

| Answer                                          | Suggested limit                         |
| ----------------------------------------------- | --------------------------------------- |
| Under ₹10,000                                   | ₹10,000                                 |
| ₹10,000 – ₹25,000                               | ₹25,000                                 |
| ₹25,000 – ₹50,000                               | ₹50,000                                 |
| ₹50,000 – ₹1,00,000                             | ₹1,00,000                               |
| Over ₹1,00,000                                  | ₹1,00,000 (no top named: raise by hand) |
| No ads yet, Not sure yet, no answer             | none                                    |
| Any answer, but the ad account is not in rupees | none (the ranges are in rupees)         |

## How planned spend is counted

Per calendar month of the ad account's timezone, for every month the campaign runs in:

- a daily budget × the days it runs in that month; a lifetime budget shared evenly over its days;
- plus the same for every **submitted** campaign of that ad account. Submitted counts from the submit on,
  also while it waits for approval, so two waiting campaigns are not promised the same money.

The month that would pass the limit most is the one named: "This would exceed your ₹50,000 monthly limit by
₹12,000: up to ₹62,000 in March 2027, together with your other campaigns." The wizard's step 2, the
checklist and the gateway use the same sum (`packages/gateway/src/ad-spend.ts`).

This is what campaigns **plan** to spend, not what Meta has billed. Meta may spend more than a daily budget
on one day and less on another. A second, hard stop is the spending limit on the ad account in Meta itself.

## Where the rules live

In the action gateway (`packages/gateway/src/ad-guardrails.ts`), not in the wizard, so the wizard, the AI
and any later module meet them.

- Every `meta.*` action must declare `adAction` (ad account, budget, change). One that does not cannot be
  defined.
- **Over the limit, or no limit: refused** with 409 (`monthly_spend_limit_exceeded`,
  `monthly_spend_limit_not_set`), for everyone, the Owner included. It is not sent to approval: raising the
  limit is its own, logged decision. Checked on the request, on approve, and once more in the transaction
  that queues the job, one publish at a time per ad account.
- **Spending less is never refused**, also when the limit was lowered meanwhile.
- **A budget change** is compared with the budget at the start of the ad account's day, so several small
  changes in one day add up. Within the percentage it goes straight through; above it an Owner's or Admin's
  own change is self-approved (D16) and an Editor's waits for approval.
- **The AI:** Manual, always approval. Assist, always approval unless the business turned the rule off;
  then small changes run and large ones wait. Autopilot, only within the Autopilot limits and the daily
  percentage. Launching a campaign always needs approval in Manual and Assist (V1 plan 9.7).

## Open

- **Raja:** confirm the suggested limits above. (20 % a day and the AI asking in Assist: decided on 30 Dec 2026, D39.)

**Day 19 (D29).** The publish passes the limit again when its job starts and right before the campaign is
switched on, and when a scheduled start is moved. A published campaign counts from its own start. A rejected,
expired or deleted one no longer counts.

**Day 20 (D30).** In the month that runs, what the ad account really spent counts for the days that are over, and the
plan only for the rest. Paused and ended campaigns plan nothing. When the limit is used up, nothing that spends this
month is allowed. A budget change is compared with the budget at the start of the ad account's day. Owners are told at
80 % and 90 %; at 100 % the ad account's campaigns are paused (`ads.monthly_limit_alerts`).
