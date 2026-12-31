# D46: The main dashboard

**Date:** 30 Dec 2026 (Week 8). **Plan:** V1 3.5, 3.6, 3.9. **Extends:** D31 (Explain), D43 (events), D45 (numbers).
**Code:** `packages/gateway/src/main-dashboard.ts`, `dashboard-explain.ts`, `smart-steps.ts`; screen
`apps/web/src/app/b/[businessId]/_dashboard/`. **For Developer B:** `docs/api/week-8-contract-answers.md`.

## Decision

1. **One period for the whole page**, compared with the period of the same length right before. The last 30 days by default, at most 366.
2. **Two reads:** the numbers (`…/dashboard`) and what to act on (`…/dashboard/actions`). One can fail without the other.
   Opening the page never calls Facebook or the AI.
3. **Budget: under 300 ms** with 50,000 contacts and 90 days of ads. A test measures it (`docs/ops/performance.md`).
4. **Modules send one value per day** (`module.metrics_reported`): business, module, key, date, value, and a currency for money.
   The value is the whole day, and the newest report wins, so repeats and late deliveries do no harm. Only keys on our list.
5. **A module without numbers is "not set up yet"**, with a next step. Its first report switches it on.
6. **"Contacted" stands in for "Replies"** until the messaging module reports replies. The page says so.
7. **Explain** works as on the Meta dashboard: on a click only, a medium task (10 credits), from the numbers on the page and names
   of sources and campaigns, never a contact. The same number of the same days is kept 24 hours and costs nothing again.
8. **Next steps are fixed rules**, no AI and no credits. The limits are data (setting `dashboard.smart_steps`): a lead waits longer
   than 24 hours, the cost per lead rose 25 % or more in a week, with at least 5 leads in both weeks. Each links to where to act,
   and is shown to those who can.
9. **A business without any contact or campaign** keeps the set-up page of Week 1 instead of a page of zeros.

## Consequences

- Explanations of both dashboards share the table `meta_metric_explanations`; its keys here start with `main.`.
- `link` of a module block is null until that screen exists.

## Open

- Raja: 24 hours, 25 % and 5 leads.
