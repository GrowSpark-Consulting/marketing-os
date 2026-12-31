# D31: The Meta Ads dashboard, Explain, campaigns on hold and draft versions

**Status:** Decided and built, 28 Dec 2026 (Week 3, day 21, Developer A). The fatigue numbers (3 times, 20 %) are settings;
**Raja may want to confirm them.** Implements V1 plan 3.1 "Meta Ads dashboard" and 3.9 "Every number has Explain".
Contracts: `packages/contracts/src/shared/meta-dashboard.ts`, `campaigns.ts`, `campaign-drafts.ts`, `approvals.ts`.
Nothing was tried with Meta: there is no app yet.

## The dashboard

- **Only our own tables** (`ad_metrics_daily`, `meta_leads`, `campaigns`). Opening it never calls Meta. Numbers are up to an
  hour old; `syncedAt` says how old.
- **It counts campaigns made in Marketing OS.** Only the month against the limit counts the whole ad account, as the
  limit does (D27, D30).
- **Per currency, never converted.** The currency with the most campaigns comes first.
- **Days are days of the ad account.** With no days given: the last 30, today where the business is included. At most 366.
- **Reach is a daily average.** Meta counts people per day and the same person comes back, so days cannot be added up. The
  average is over the days on which ads were shown.
- **Best and worst** by cost per lead, among campaigns with at least 5 leads in the period. With one such campaign there is
  a best and no worst; with none, a sentence says so. For the same price, more leads is better.
- **Pace** is spend against an even spend: more than 20 % below is slow, more than 20 % above is fast. For a campaign: since it
  started, with today's budget, and nothing before its first full day. **Days it was paused count as time passed**, so a
  daily budget that was paused for a while shows as slow.

## Ad fatigue

A warning when one person saw the ads **more than 3 times in the last 7 full days and** the click rate fell by **at least 20 %**
against the 7 days before. Only for campaigns that run. Business setting `ads.fatigue_warning`:
`{ "frequencyAbove": 3, "ctrDropPercent": 20 }`; new businesses copy it, a missing or unreadable one means these numbers.

People cannot be added up from our daily rows, so the nightly sync asks Meta for the 7 days as one: **one more call per ad
account and night** (486 a day instead of 485). It is kept on the campaign with its last day, and hidden when more than one
night was missed. A new campaign has it after its first night.

## Explain

- Task `meta.dashboard_explain`, **medium, 10 credits**, only on a click. Owner, Admin and Editor.
- **The AI gets our stored numbers and campaign names.** Never a lead, a contact or the name of an ad account.
- **The answer is checked:** a number we did not give, or a link, makes it unusable. It is asked once more, then the person
  gets a plain message. A second question costs credits too, as with the ad texts (D28).
- Up to three next steps, as text. Nothing happens by itself: a person does it on the screens that go through the gateway.
- **Kept 24 hours per business, number, period and currency** in `meta_metric_explanations`. The same question is free, for
  everyone in the business. The numbers of today go on changing meanwhile: `explainedAt` says when it was written. A
  double click is one question on one server; on two servers at the same moment it could be two.

## Campaigns on hold

Dev B's review found that a campaign stopped by "Pause all" or by the monthly limit could be started again by Retry.

- Both put every campaign they stop **on hold**, with who, when and why, also one that is being made and a start still to come.
  A pause of one campaign does not. A hold that is there is not replaced.
- While on hold: retry, resume by an Editor, and **everything the AI asks for** are refused with 409 `campaign_on_hold`; so are
  "Resume", "Run now" and "Retry" of its start in Scheduled Tasks, and approvals asked for before the hold.
- **Only an Owner or Admin lifts it, by resuming the campaign.** All checks run again. The hold goes when the campaign really
  runs (or is planned) again; when a check fails it stays.
- A hold by the monthly limit can be lifted only when the ad account is below its limit: it was raised, or the new month began.
- Members may still pause it, change its budget, move its start or delete what was made: none of these starts it.
- Switched on in Ads Manager it runs, because we do not undo what is done there (D30), and it stays on hold here.
- Campaigns that "Pause all" or the limit stopped before this migration were put on hold by it.
- **31 Dec 2026 (D48):** an Owner or Admin who pauses or cancels a campaign's planned start puts it on hold as well.

## Draft versions

- A draft's version goes up with every saved change, and when it opens again. Looking at it, or checking it again, does not count.
- Submit sends the version on the screen; another one is refused with 409 `draft_changed`. Required since day 23: 400 without it.
- An approval keeps the version **and a fingerprint of what would be published** (Page, form, address, targeting). When either
  is different on approve: 409 `draft_changed`, the approval is closed as `cancelled` with `stale: true`, the draft opens
  again, and whoever asked is told to review it. Approvals from before today have no fingerprint and compare the version.

## Images

Campaigns read images through `getMediaForAds` of the media module (Dev B). No code of ours reads her tables any more,
and the place where a file is stored stays inside (tests guard both).

## To confirm live, in a sandbox ad account first

1. Insights over 7 days without `time_increment` give one row per campaign, with `frequency`.
2. Our dashboard's spend, impressions, reach of a day, clicks and leads equal Ads Manager for the same day.
3. Clicks: since day 22 `clicks` and `ctr` are Meta's link clicks (`inline_link_clicks`); all clicks are `allClicks`.
   Compare with the columns "Link clicks" and "CTR (link click-through rate)" of Ads Manager.

## Open

- **Raja:** the fatigue numbers. (Link clicks or all clicks: decided on day 22, link clicks are the main number.)
