# D29: Publishing campaigns to Meta

**Status:** Decided and built, 28 Dec 2026 (Week 3, day 19, Developer A). Off everywhere until the
controlled test. This is the Week 3 Backend Plan's "a publish that fails halfway" (its "D17": the repo
already used that number). Implements V1 plan 3.1 (steps 5 and 6), 9.6, 9.7 and 9.8. Drafts are D26, spend
guardrails D27, the checklist D28. Contract: `packages/contracts/src/shared/campaigns.ts`.

Meta's docs were read on 28 Dec 2026 for Marketing API v27.0.

## Two switches, both off

| Switch                 | For                | Where                                                                  | Default     |
| ---------------------- | ------------------ | ---------------------------------------------------------------------- | ----------- |
| `META_PUBLISH_ENABLED` | the whole platform | environment of the **worker** (the API does not need it)               | off         |
| `meta_publish`         | one business       | a row in `feature_flags`, set with `pnpm meta:publish` (runbook, § 11) | no row: off |

- A campaign is created and switched on only when **both** are on. The worker asks before every step, so
  switching either off also stops a publish that is under way, before its next step.
- Off: the submit and the approval work as usual, then the campaign stops as `publishing_off`: "Publishing
  is switched off for this workspace." After switching on, "Retry" continues.
- The switches do not stop three things: the images step 3 sends to the ad account's library when a draft is
  saved (D28: files only, no ad, no spend); deleting what was created, which must always be possible; and
  campaigns that already run. Pausing those always works, also with both switches off (D30).
- `pnpm meta:publish` writes `feature_flag.changed` in the business's activity log.

## From submit to running

1. **Submit** runs the checklist again, opening the landing page once more, then asks the gateway for
   `meta.campaign.publish`. An Owner's or Admin's submit is their own approval, logged; an Editor's and the
   AI's wait in the Approvals inbox (Autopilot within its limits: D16, D27).
2. The gateway names the draft **and its version**: what was approved is what is published. A submitted draft
   is locked.
3. **The worker makes four objects, all `PAUSED`:** campaign, ad set, creative, ad. The connector always
   sends `PAUSED` itself and refuses a caller's own status.
4. **The last checks**, right before switching on: approved, end date not passed, monthly limit, the whole
   checklist, the ad account read live from Meta, its payment method, and the global AI pause when the AI
   asked for the campaign.
5. **A start still to come** becomes a scheduled task (Module 6). At the start, step 4 runs again.
6. **Switched on** in the order ad, ad set, campaign. The campaign is last: until then nothing can run.
7. Meta's status of the ad is read once ("in review"). Day 20 keeps it up to date.

Submitting twice, approving twice, or a job delivered twice publishes once: a draft has one live campaign,
an approval is used once, and the campaign names the one job that may work on it, which holds it with a lease.

### What does not stop a submit

- **No payment method** (a change to D28, where every `fail` stopped it). The campaign is made, stays
  paused and waits as `needs_payment_method`. `checklist.canSubmit` says whether a submit is possible;
  `ready` keeps its meaning. When Meta does not tell us whether there is one, we go on.
- **An image on its way to Facebook**: `waiting_for_images`, it goes on by itself. An image our own media
  library is still preparing does stop it.

## When it fails halfway

- **Stop, stay paused, say why.** The failed step and our own words are saved; Meta's text is never kept or
  shown, only its error numbers in the activity log. Whoever submitted is told.
- **A saved Meta ID is never made again.** Each ID is saved before the next step starts.
- **An unknown result** (no answer after we asked) is never simply tried again. We save that we are about to
  ask; if there is no ID afterwards, we wait until 20 seconds have passed and look in the ad account for our
  mark, `[MOS-…]` in the object's name. Found: we take that one. Not found: only then it is made. Meta has no
  documented search by name, so we read the list and compare.
- **An unknown result while switching on** the campaign: it is paused again. If even that gets no answer,
  the message says to check Ads Manager.
- **Outages and rate limits** are tried again by themselves a few times. A refusal is not.
- **Retry** goes on from the failed step. **Delete what was created** removes the campaign, with its ad set
  and ad, and the creative, and opens the draft again; a new submit makes a new campaign. Both go through
  the gateway and are logged. Neither needs a second approval: a retry publishes what was approved, and
  a deletion only removes paused objects. Editors may do both. A campaign that ever ran cannot be deleted here.
- A campaign whose job gave no sign of life for 15 minutes can be retried or deleted.
- **Every retry runs all last checks again** (step 4 above) before anything is switched on, whoever retries and however
  much later. A partly active campaign cannot be deleted here (409): pause it first (day 20).

## Payment method

`POST …/campaigns/{id}/recheck-payment` reads the ad account again and goes on when there is one. The person
adds it in Meta's own window: card details never reach our servers.

## Landing page tags

`utm_source=facebook`, `utm_medium=paid`, `utm_campaign=<our campaign ID>`, `utm_content=<our ad ID>`. IDs, not
names, so renaming loses nothing and Week 4's forms can look the campaign up. All other parameters and the part
after `#` stay. **A `utm_` tag the address has already is kept**: the client set it on purpose.

## Moving a scheduled start

- In Scheduled Tasks, as any task. The spend limit is worked out again with the new date (the month changes),
  and the approval rules apply: Owner and Admin at once, an Editor's change waits.
- Not to or after the end date (`start_after_end`).
- A start that failed shows as `failed` there; it can be tried again there or on the campaign.

## Currencies

Meta counts COP, CRC, HUF, IDR and TWD in whole units where ISO 4217 has cents, and currencies with three
decimals differently as well. An amount would be 10 to 100 times off, so an ad account in one of these cannot
publish yet (`currency_not_supported`).

## Tables

`campaigns`, `ad_sets`, `ad_creatives`, `ads` (`a-campaigns.prisma`). They hold our status and Meta's side
by side. The budget is copied at the submit.

## To confirm live, in a sandbox ad account first

1. The four creates and the switching on, as the recorded answers have them.
2. The link in an ad with an instant form: we send `https://fb.me/`; Meta's samples say `http`.
3. Whether a special ad category also needs `special_ad_category_country` (not documented when).
4. A daily and a lifetime budget: the amount in Ads Manager is the amount we show.
5. A start time that has passed or is changed after the ad set was made.
6. The list shows a new object within 20 seconds, with our mark in the name.
7. Deleting: what goes with the campaign, and the error for something already gone (we take code 100).
8. An ad account without an Instagram account.
9. Whether Meta reviews ads while they are paused.
10. Whether we can read the payment method (`funding_source`) with our permissions.
11. Ads in the EU need a payer and a beneficiary: not sent yet, so Meta will refuse those.

## Open

- **An ad account with more than 10,000 creatives:** the search after an unknown result cannot finish. The
  campaign stays `failed`, with "Delete what was created".
- Delivery status kept up to date, pause and resume, budget changes: built on day 20 (D30).
