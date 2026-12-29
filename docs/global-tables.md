# Global tables

Every table carries `business_id` (UUID, NOT NULL, foreign key, first column in its indexes)
**except** the tables listed here (`CLAUDE.md` rule 2). Adding a table to this list needs a written
decision in `docs/decisions/`. From day 2, the schema guard test fails CI when a model has no
`businessId` and is not listed here.

| Table                   | What it holds                                                                                                                                                                                                                              | Added                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| `users`                 | Sign-in provider and provider user ID (unique together), email, name, last seen                                                                                                                                                            | Week 1 plan (day 3; `a-identity.prisma`)   |
| `platform_settings`     | Platform-wide config: default limits, credit value, plans (later), maintenance flags                                                                                                                                                       | Week 1 plan (day 2)                        |
| `ai_model_defaults`     | Which provider and model each AI task uses by default                                                                                                                                                                                      | Week 1 plan (day 5)                        |
| `ai_feature_tiers`      | Each AI task's cost tier (light, medium, heavy), credits per unit, whether it shows the heavy-task notice                                                                                                                                  | 14 Dec 2026 (Week 1 plan section 6; day 4) |
| `meta_data_deletions`   | Meta's deauthorise and data-deletion callback requests: confirmation code, status, hashes of Meta's user ID (no personal data); one request may touch several businesses (D23)                                                             | 23 Dec 2026 (D23; day 13)                  |
| `user_idempotency_keys` | Idempotency-Key and stored response for the signed-in user's requests that run before any business exists (create business, accept invitation); always read by user ID                                                                     | 16 Dec 2026 (D15; day 6)                   |
| `forwarder_pages`       | On a forwarder hub: which other deployment receives which Facebook Page's leads (Page ID and deployment name only)                                                                                                                         | 28 Dec 2026 (D23 "Forwarder"; day 22)      |
| `forwarder_deliveries`  | On a forwarder hub: Meta's events on their way to another deployment: Meta's IDs of the lead, Page, form and ad, or the `meta_data_deletions` row; status, attempts, a short error code. Never a lead's answers or anything about a person | 28 Dec 2026 (D23 "Forwarder"; day 22)      |
| `forwarder_nonces`      | On a hub and a spoke: signatures already used between the two, for a few minutes                                                                                                                                                           | 28 Dec 2026 (D23 "Forwarder"; day 22)      |
| `business_deletions`    | One row per deleted business: its ID, when, and the ID of the user who asked. No personal data; the business itself is gone                                                                                                                | 29 Dec 2026 (D36; day 33)                  |

`businesses` is the tenant root: its own `id` is the business ID, so it has no `business_id` column.
