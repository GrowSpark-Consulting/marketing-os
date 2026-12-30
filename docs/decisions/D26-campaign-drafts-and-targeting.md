# D26: Campaign goals, wizard drafts and targeting

**Status:** Decided and built for wizard steps 1 and 2, 27 Dec 2026 (Week 3, day 17, Developer A). This
is the Week 3 Backend Plan's decision "D14" (the repo already used that number). Implements V1 plan 3.1
"Creating a campaign". The spend guardrails are D27, steps 3 and 4 and the checklist D28. Contract:
`packages/contracts/src/shared/campaign-drafts.ts`.

Meta's docs were read on 27 Dec 2026 for the pinned version, Marketing API v27.0: ad set reference
("ODAX Objectives" table, `destination_type`), Special Ad Categories, Basic Targeting, Targeting Search,
Budgets, and the ad account's `minimum_budgets`, `saved_audiences` and `reachestimate`.

## Goals

Only **Get leads** can be chosen. The others are mapped to Meta now and wait behind a feature flag each.

| Goal               | Flag (`feature_flags.key`) | Meta objective     | Optimisation goal   | Destination                     |
| ------------------ | -------------------------- | ------------------ | ------------------- | ------------------------------- |
| Get leads, form    | none: always on            | OUTCOME_LEADS      | LEAD_GENERATION     | ON_AD (instant form)            |
| Get leads, page    | none: always on            | OUTCOME_LEADS      | OFFSITE_CONVERSIONS | WEBSITE, with the Pixel         |
| Get WhatsApp chats | `ads.goal.whatsapp_chats`  | OUTCOME_ENGAGEMENT | CONVERSATIONS       | WHATSAPP                        |
| Get website visits | `ads.goal.website_visits`  | OUTCOME_TRAFFIC    | LANDING_PAGE_VIEWS  | WEBSITE                         |
| Get calls          | `ads.goal.calls`           | OUTCOME_LEADS      | QUALITY_CALL        | not named in Meta's docs: check |
| Grow followers     | `ads.goal.followers`       | OUTCOME_ENGAGEMENT | PAGE_LIKES          | ON_PAGE                         |

- The table is code (`packages/connectors/meta/src/goals.ts`): a mapping is a fact about Meta, reviewed
  like code. Which goals are on is data: a row in `feature_flags` per business; no row means off.
- Choosing a goal that is off is refused (400 `goal_not_available`). A draft whose goal is switched off
  later keeps it and shows it as a problem.

## Drafts

- **A draft lives only here** (`campaign_drafts`). Until the submit of day 19, every call to Meta is a
  read. A test runs the whole wizard and checks that nothing but GET is sent.
- **One row, JSON per step**, with `schema_version`. The steps change together with the wizard, are
  always read as a whole, and nothing searches inside them. Data is checked with Zod on write and read.
- **The ad account is fixed at the start**: its Meta ID, name, currency and timezone are copied into the
  draft. Amounts are in that currency, dates are wall-clock times in that timezone (UTC is shown next to
  them). A draft for another currency or timezone than the business's shows `currency_mismatch` /
  `timezone_mismatch`. Not a foreign key: the draft survives a disconnect.
- **Saved with problems, not refused.** People fill the wizard in any order, so a value that breaks a
  rule is saved and listed in `issues` (field path, code, plain message). Refused (400) are only values
  of the wrong shape, goals that are off, and places, interests or audiences Meta does not know.
- **Every read checks again** against today's date, the cap, the flags and the address in the Business
  Brain. The list shows the statuses of the last save.
- **Two people at once:** fields are merged, and a save only wins when nobody saved in between
  (`version`); otherwise it is merged into the newer draft and tried again.
- Every write is in the activity log, with field names only.

## Rules of step 2

| Rule           | Value                                                                                                                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Age            | 18 to 65 (65 means 65+). Meta allows 13+; we start at 18                                                                                                                                                                |
| Radius         | city 17–80 km or none; our address 1–80 km                                                                                                                                                                              |
| Minimum budget | Meta's `minimum_budgets` for the ad account's currency, read once a day. Below the lowest figure: a problem. Below the figure for "clicks and likes": a warning, because Meta does not say which one lead campaigns use |
| Monthly cap    | D27                                                                                                                                                                                                                     |
| Dates          | start not in the past; end after start; a total budget needs an end; a daily budget needs more than 24 hours                                                                                                            |
| Saved audience | stands in for locations, ages, gender and interests; both together is a problem                                                                                                                                         |
| Budget level   | Advantage campaign budget by default, or the ad set; never both (Meta's rule)                                                                                                                                           |

**Special ad categories** (Meta's current values: housing, employment, financial products and services,
which replaced credit in January 2025, and social issues, elections or politics). The answer is
required, also when it is "none". Wording (`SPECIAL_AD_CATEGORY_OPTIONS`), **approved by Raja, 30 Dec 2026**, in this order:
"Housing: homes, plots or rentals"; "Jobs: job openings or hiring"; "Credit and money: loans, cards, insurance or investments";
"Social issues, elections or politics"; "None of these". For the first three:

- ages 18–65+ and all genders only; no postcodes; no saved audiences;
- **no interests at all.** Meta allows a list of its own but offers no way to read that list, so any
  interest could be refused at publish;
- **at least 25 km around a place, 15 km in Europe.** Meta states 25 km for the US and Canada and 15 km
  for Europe, and nothing for other countries such as India. We use 25 km there: Meta cannot refuse the
  wider one. To relax after a live check.

Social issues, elections or politics: no limits on the audience, but not in the EU (Meta stopped those
ads there in October 2025).

## Targeting search

- Places and interests are always picked from Meta's search, never typed. The server checks each ID
  (its own recent results, else a look-up) and stores Meta's names, never the browser's.
- Every call runs in the ad account's line of the limiter (D23 day 15), also `/search`, which is not
  under the ad account's address.
- Remembered in memory: searches, saved audiences and estimates 10 minutes, minimum budgets 24 hours,
  each per business and ad account. Our own limits: 60 searches and 60 saves a minute per user.
- **"Our address"** is the accepted address in the Business Brain, sent to Meta as text. It follows the
  Brain: a changed address counts at once.
- **The estimate never blocks**: the route always answers 200 and says when there is no number. For a
  saved audience it is Meta's rough size of that audience.
- **When Meta is down**, everything that needs no look-up still saves; the minimum budget is then a
  warning.

## A refused token is recorded as the system

An Editor may search places, and Meta may answer that the connection's token no longer works. The
connection then becomes `needs_reconnect`, written **by the system**, exactly as the daily check does
(D23): it is Meta's news, not a change by the Editor, and the vault still refuses every change by
anyone but an Owner with a recent sign-in.

## To confirm live with the real ad account

1. `reachestimate`: Meta's page shows `data` once as an object and once as a list; both are read.
2. The look-up of places by key (`adgeolocationmeta`), above all Indian postcodes (`IN:600020`).
3. An Indian address as text (`custom_locations.address_string`): does Meta find it? If not, the Brain
   needs coordinates.
4. Which minimum Meta applies to lead campaigns in INR.
5. The radius for housing, jobs and financial ads in India.
6. The destination value for "Get calls", before its flag is switched on.
7. Currencies where Meta counts in whole units but ISO has cents (for example HUF, IDR, TWD): amounts
   must be converted at publish. INR and USD are not affected.
