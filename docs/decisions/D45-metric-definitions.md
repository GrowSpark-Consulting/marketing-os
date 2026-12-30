# D45: What the numbers mean, and the daily numbers behind them

**Date:** 30 Dec 2026 (Week 8). **Plan:** V1 3.5, 3.6, 4.5. **Extends:** D24 (contacts), D30 (Meta dashboard), D34 (touches).
**Code:** `packages/contracts/src/shared/metrics.ts`, `packages/db/src/metrics-rollup.ts`, `packages/gateway/src/metrics-rollups.ts`;
tables `business_metrics_daily`, `metrics_refresh_marks`. **Every number explained:** `docs/metrics.md`.

## Decision

1. **One list of definitions**, in code and in `docs/metrics.md`. A test fails when they differ. No screen defines a number itself.
2. **Currencies are never added or converted.** Each has its own block, the business's own first.
3. **Days:** leads, customers and revenue in the business's timezone; Meta's numbers in the ad account's, as in Ads Manager.
4. **Credit:** the last touch before the sale by default, the first on request. Never both added. The totals are the same.
5. **Each number belongs to the day it happened.** Leads: every enquiry, not every person, and no imports. Contacted: the change
   from New to Contacted or Customer. Customers and revenue: the day the contact became a customer.
6. **Cost per lead** divides by Facebook's own count of leads, as on the Meta dashboard. **Cost per customer** divides by the
   customers whose touch is a campaign in that currency.
7. **A table of daily numbers per business**, per source and campaign. Database triggers note each day that a change makes out of
   date, in the transaction of the change. A refresh works those days out again, whole, so running it twice changes nothing.
8. **When it is refreshed:** on every new lead (event), before the dashboard is read, and every night for the last 7 days.
   So the dashboard is right the moment it opens, also when the worker is behind.
9. **Meta's numbers are not copied.** They are a daily table already (`ad_metrics_daily`).

## Why

- Counting 50,000 contacts on every visit is slow. Working out only the changed days is fast, and cannot drift like adding up
  "+1" for every event would.
- Deleting or erasing a contact also corrects the past, because it marks its days.

## Consequences

- A change of the business's timezone works out all days again.
- `MetricsRollupStore` is one more store with raw SQL inside `packages/db`. It reads one business at a time.
- Both tables hold no personal data and are deleted with the business (D36). The daily numbers are in the export (D25), because
  what the modules reported cannot be worked out again. The marks are not.

## Open

- Raja: the definitions themselves, and whether messaging spend joins "Total spend" once that module is there.
