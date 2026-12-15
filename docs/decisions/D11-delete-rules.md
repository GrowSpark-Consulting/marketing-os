# D11: Foreign-key delete rules and the hard-delete path

**Status:** Decided, 15 Dec 2026 (day 2).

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

## Consequences

- New tables pick a rule deliberately. Default choice for business-owned history (activity log,
  approvals, AI usage, outbox events): `RESTRICT`, so an accidental `DELETE FROM businesses` fails
  instead of silently removing history.
- A cascade is acceptable only for pure configuration or child rows that have no meaning alone.
