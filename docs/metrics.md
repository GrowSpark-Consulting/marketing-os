# What the numbers mean

The same name is the same number on every dashboard. Code: `packages/contracts/src/shared/metrics.ts` (a test compares it with
this page). Decision: D45.

## Rules

1. **Currencies are never added together or converted.** Money is shown per currency, the business's own first.
2. **Days.** Leads, customers and revenue count days in the business's timezone. Ad numbers (Meta's) count days in the ad account's
   timezone, as Meta Ads Manager does. When the two differ, the edges of a period differ by some hours.
3. **Who gets the credit.** A customer and its value count for one touch: the **last** one before the sale, or the **first** one when
   the reader switches. These are two views of the same money and are never added together. The totals are the same in both.
4. **Every number belongs to the day it happened.** A customer won today may come from a lead of last month. So the share of leads
   that became customers can pass 100 % in a short period.
5. **A comparison** is with the period of the same length right before. No percentage when the number was 0 then.
6. **A rate or a price without anything to divide by is empty**, not 0.
7. Contacts that are deleted or being erased count nowhere, also not in the past.

## The numbers

| Key                 | Name                             | Meaning                                                                                                       | How                                                                          | Days       |
| ------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| `spend`             | Total spend                      | What the campaigns made in Marketing OS spent                                                                 | `ad_metrics_daily`, campaign rows, per currency                              | Ad account |
| `impressions`       | Impressions                      | How often the ads were shown                                                                                  | The same rows                                                                | Ad account |
| `reach`             | People reached                   | People who saw something of you, counted once a day: the same person on two days counts twice                 | Daily reach added up, plus the reach the social module reports               | Ad account |
| `link_clicks`       | Link clicks                      | Clicks on an ad that lead to the form or the website                                                          | The same rows as spend                                                       | Ad account |
| `ctr`               | Click rate (CTR)                 | Link clicks per 100 impressions                                                                               | link clicks × 100 ÷ impressions                                              | Ad account |
| `cpm`               | Price of 1,000 impressions (CPM) | Spend per 1,000 impressions                                                                                   | spend × 1,000 ÷ impressions                                                  | Ad account |
| `leads`             | Leads                            | Enquiries from every channel. Somebody who enquires twice is two leads. Imported contacts are not leads (D24) | Touches (`contact_touches`) that are not an import                           | Business   |
| `cost_per_lead`     | Cost per lead                    | Ad spend divided by the leads the ads brought, as Facebook counts them                                        | spend ÷ Facebook's leads of the same campaigns, per currency                 | Ad account |
| `replies`           | Replies                          | Leads that replied to a message. Until WhatsApp or email is set up: `contacted`, and the screen says so       | Reported by the messaging module                                             | Business   |
| `contacted`         | Contacted                        | Leads whose status changed from New to Contacted or Customer                                                  | Status changes of contacts that enquired at least once                       | Business   |
| `customers_won`     | Customers won                    | Contacts marked as Customer, on the day they became one                                                       | Contacts that are customers now. Not: people imported as customers           | Business   |
| `revenue`           | Revenue                          | The value given to those customers, on the day they became customers                                          | Sum per currency                                                             | Business   |
| `cost_per_customer` | Cost per customer                | Ad spend divided by the customers those ads brought                                                           | spend ÷ customers whose touch (last or first) is a campaign in that currency | Business   |

**Leads on the main dashboard and on the Meta dashboard differ.** The main dashboard counts what is in Contacts, from every channel.
The Meta dashboard shows Facebook's own count for its campaigns, so it matches Ads Manager. Cost per lead uses Facebook's count on both.

## The funnel

| Step               | What it counts today                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Reached            | People reached by the ads; plus the social module's reach                                                                               |
| Visited or engaged | Link clicks on ads; plus website visitors and social engagements, once those modules report. One person can be in more than one of them |
| Leads              | `leads`                                                                                                                                 |
| Replies            | `replies` from the messaging module; until it reports, `contacted`                                                                      |
| Customers          | `customers_won`                                                                                                                         |

The percentage of a step is of the step before it. The steps count different things on different days, so it is a guide, not an exact rate.

## What the modules report

One value per day (`docs/api/week-8-contract-answers.md`). Followers are shown as of the last day; the others are added up.

| Module      | Key                  | Name                       | In the funnel      |
| ----------- | -------------------- | -------------------------- | ------------------ |
| `website`   | `visitors`           | Visitors                   | Visited or engaged |
| `website`   | `page_views`         | Page views                 |                    |
| `website`   | `form_submissions`   | Forms sent                 |                    |
| `website`   | `search_impressions` | Shown in Google Search     |                    |
| `website`   | `search_clicks`      | Clicks from Google Search  |                    |
| `website`   | `posts_published`    | Blog posts published       |                    |
| `messaging` | `sent`               | Messages sent              |                    |
| `messaging` | `delivered`          | Delivered                  |                    |
| `messaging` | `read`               | Read or opened             |                    |
| `messaging` | `replies`            | Leads that replied         | Replies            |
| `messaging` | `clicks`             | Clicked                    |                    |
| `messaging` | `unsubscribes`       | Unsubscribed               |                    |
| `messaging` | `spend`              | Messaging spend            |                    |
| `social`    | `reach`              | People reached             | Reached            |
| `social`    | `engagements`        | Likes, comments and shares | Visited or engaged |
| `social`    | `posts_published`    | Posts published            |                    |
| `social`    | `followers`          | Followers                  |                    |

Messaging spend is not part of **Total spend** yet: Raja decides when the messaging module is there.
