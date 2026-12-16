# D11: Foreign-key delete rules and the hard-delete path

**Status:** Decided, 15 Dec 2026 (day 2). Updated 16 Dec 2026: the `RESTRICT` default for history
tables (item 5) is decided, no longer a proposal.

## Decision

1. **The delete rule is chosen per table, never as a blanket default.** Every relation in a
   schema file states its `onDelete` explicitly, with a one-line comment saying why.
2. **Day 2 tables:**

   | Table               | References   | On delete   | Why                                                                     |
   | ------------------- | ------------ | ----------- | ----------------------------------------------------------------------- |
   | `business_settings` | `businesses` | **CASCADE** | Configuration only: no meaning without the business, no history to keep |
   | `feature_flags`     | `businesses` | **CASCADE** | Same                                                                    |

   All foreign keys use `ON UPDATE RESTRICT`: IDs never change.

3. **Day-to-day deletes are soft** (`deleted_at`, CLAUDE.md rule 19). A business is never removed
   with a plain `DELETE` in normal use, so the cascades above only run on the hard-delete path.
4. **The "delete my data" hard-delete path is an explicit, ordered job, not a cascade from
   `businesses`.** The activity log (day 6) is append-only (rule 18) and will block deletes, and later
   tables (contacts, consent, approvals, files in R2) need their own steps. The job deletes each
   table in a fixed order, removes files and connected-account secrets, and records what it did.
   It is built with the business export/delete work; it needs the Owner role and a recent re-login
   (rule 12).
5. **Business-owned history tables use `ON DELETE RESTRICT`** (decided 16 Dec 2026): activity log,
   approvals, AI usage, outbox events, and any later table that records what happened. An
   accidental `DELETE FROM businesses` (or of a parent row) then fails instead of silently removing
   history; only the hard-delete job removes those rows, in its fixed order.

## Consequences

- New tables pick a rule deliberately; history tables start from `RESTRICT` (item 5).
- A cascade is acceptable only for pure configuration or child rows that have no meaning alone.
- Between two business-owned tables the foreign key is composite (D12), so `SetNull` and
  `SetDefault` are not available there: they would also clear `business_id`.
