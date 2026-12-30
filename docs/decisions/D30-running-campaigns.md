# D30: Campaigns that run: pause, budget, numbers and the monthly limit

**Status:** Decided and built, 28 Dec 2026 (Week 3, day 20, Developer A). **The numbers 80 %, 90 % and 100 %
wait for Raja's confirmation.** Implements V1 plan 3.1, 3.7 and 9.7 and the Week 3 Backend Plan's "insights
timing". Publishing is D29, the limit itself D27. Contract: `packages/contracts/src/shared/campaigns.ts`.

Meta's docs were read on 28 Dec 2026 for Marketing API v27.0. No live call has been made yet.

## Who may do what

| Action            | Member (Owner, Admin, Editor)                                           | AI                        | System                        | Needs the publish switches |
| ----------------- | ----------------------------------------------------------------------- | ------------------------- | ----------------------------- | -------------------------- |
| Pause             | at once                                                                 | always waits for approval | at the monthly limit, at once | **no**                     |
| Pause all         | Owner and Admin, at once                                                | always waits for approval | at the monthly limit          | **no**                     |
| Resume            | at once, after the checks below                                         | D27's rules for the AI    | never                         | yes                        |
| Change the budget | a cut at once; an Editor's raise above 20 % or ₹2,000 a day waits (D39) | D27's rules for the AI    | never                         | yes                        |

- **Pausing always works.** It ignores both switches, the limits and any change under way, and has its own rate
  limit so that retries cannot use it up. If a call to switch on may still be on its way, the campaign is
  paused once more after it.
- **A pause that Meta does not take** is tried again by itself; then the campaign is shown as still running, and
  Owners, Admins and whoever asked are told to pause it in Ads Manager.
- **Pause all** covers one ad account or all: what runs, what is being published (it stops as `blocked`, Retry
  goes on) and starts still to come (their scheduled task is paused). Each campaign on its own: one that fails
  does not keep the others running.
- **Resume** checks again right before it switches on: both switches, the monthly limit with numbers read at that
  moment, the ad account and its payment method, the end date, and the checklist items that can have changed.
  The campaign is switched on last. If Meta does not answer, it is paused again.
- **Our record changes when Meta has said yes**, never before. Until then `change` says what is under way.
- Everything goes through the action gateway and is logged with who asked.

## Changes made in Ads Manager

The status sync takes over name, on or off, budget and end date into our record. It never writes to Meta. Logged as
`campaign.changed_outside`, "changed outside Marketing OS", with the old and new values. Deleted or archived there:
`ended`. Rows changed by us in the last two minutes are skipped, because Meta's lists may lag behind.

## The syncs

Hidden system tasks, one row per business each, started when a campaign is switched on. They end by themselves when
there is nothing left to watch.

| Task                        | When                                                  | Calls per ad account and run                            |
| --------------------------- | ----------------------------------------------------- | ------------------------------------------------------- |
| `meta.campaign_status_sync` | every 15 minutes; hourly while everything is paused   | 4: ad account, campaigns, ad sets, ads                  |
| `meta.insights_sync`        | hourly, today                                         | 4: whole ad account this month, campaigns, ad sets, ads |
| `meta.insights_resync`      | 03:00 of the business: today and the 7 days before it | 4                                                       |
| `meta.no_leads_check`       | hourly (day 23)                                       | none: it reads our own database                         |

- **About 485 calls a day per ad account, however many campaigns it has** (up to 50; then the lists are read in
  parts). One running campaign therefore costs about 485, ten together the same. Extra: one call for each
  campaign missing from the lists, and the resyncs of assets when the ad account's state changed.
- **No batch or async requests:** Meta counts every request in a batch as its own call, so one list for the whole ad
  account is cheaper. Everything goes through the limiter (D23).
- **Numbers are read for** campaigns that run, or were paused or ended in the last 7 days. Older ones keep what they
  have.

## No leads (day 23)

A Page with leads turned on **and** at least one running lead campaign (instant form) that got no lead for 24 hours: Owners
and Admins get one notification, "No leads from <Page> in 24 hours — check the form and the connection".

- **The time runs from** the latest of the Page's last lead (from any of its forms), when its leads were turned on, and
  when its longest-running campaign was switched on or resumed (`campaigns.running_since`) or was due to start.
- **Once:** the notification's key names the last lead, so the next one can only come after another lead.
- **The hours are data:** business setting `ads.no_leads_alert` = `{ "hours": 24 }`, 1 to 720; unreadable means 24.

## `ad_metrics_daily`

One row per object and day, in the ad account's timezone: unique on `(business_id, level, meta_object_id, date)`.
Reading a day again updates its row. Levels: `campaign`, `ad_set`, `ad`, and `account` (the whole ad account,
campaigns made in Ads Manager included, for the monthly limit). Money in minor units. Reach and frequency are of
that day: they cannot be added up over days. Leads are Meta's `lead` action.

## The monthly limit while campaigns run

- Measured with what the **whole ad account** really spent since the first of the month, in its own timezone.
- Setting `ads.monthly_limit_alerts`: `{ "notifyPercents": [80, 90], "pausePercent": 100 }`. New businesses copy it
  from `business.default_settings`; the migration gave existing ones the same row. Missing or unreadable means
  these numbers.
- **80 % and 90 %:** Owners are told once each, per ad account, month and limit.
- **100 %:** the system pauses every running campaign of that ad account, and only that one, and tells the Owners. A
  pause that failed is tried again with the next sync. Nothing is switched on again by itself: raise the limit or
  wait for the new month, then resume.
- **Publish, resume and budget changes** count what was spent for the days that are over and the plan for the rest.
- **It can be passed by a little.** Numbers are read hourly and Meta refreshes them about every 15 minutes, so an ad
  account can overspend by what it spends in that time.

## Meta's own spending limit

The backstop for the point above. An ad account without one gets a warning on the campaign list, the campaign and the
checklist (`account_spending_limit`), with the next step. We never set it, and it never stops a submit.

## To confirm live, in a sandbox ad account first

1. A budget change: the unit of the amount, and how often Meta allows one.
2. Filtering the insights by campaign ID, and what comes back for deleted objects.
3. `end_time` of an ad set: its format, and what an ad set without one returns.
4. The lists leave out archived and deleted campaigns, and reading one by ID then says so.
5. `spend_cap` of an ad account: what comes back when none is set.
6. The `lead` number equals the one in Ads Manager, for instant forms and for landing pages.
7. How late a change made in Ads Manager, and a rejected ad, show up.
8. The real number of calls in Meta's usage headers, for one day.

## Open

- **Raja:** confirm 80 %, 90 % and the automatic pause at 100 %.
