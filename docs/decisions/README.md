# Decision records

One short file per decision. A decision here overrides the PDFs in `docs/` where they differ;
when a decision changes, update the file (with the date) and note it in the week summary.

| #                                          | Decision                                                                                                                                                  | Status                        | Date        |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------- |
| [D1](D1-sign-in-provider.md)               | Sign-in provider: Clerk                                                                                                                                   | Decided                       | 15 Dec 2026 |
| [D2](D2-team-roles.md)                     | Team roles: Owner, Admin, Editor, Viewer                                                                                                                  | Decided                       | 15 Dec 2026 |
| [D3](D3-repository.md)                     | One private monorepo; merge only through PRs with green CI                                                                                                | Decided                       | 15 Dec 2026 |
| [D4](D4-versions.md)                       | Versions: Node 24 LTS, TypeScript 6.0 strict, Express 5, Prisma, Zod 4, PostgreSQL 17, BullMQ, pnpm 11                                                    | Decided                       | 15 Dec 2026 |
| [D5](D5-business-in-url.md)                | The API knows the business from the URL                                                                                                                   | Decided                       | 15 Dec 2026 |
| [D6](D6-id-format.md)                      | UUID v7 for every record                                                                                                                                  | Decided, implemented on day 2 | 15 Dec 2026 |
| [D7](D7-environments.md)                   | Environments: local, staging, production                                                                                                                  | Decided                       | 15 Dec 2026 |
| [D8](D8-database-and-redis-hosting.md)     | Database on Supabase Postgres (Singapore); Redis on Render Key Value                                                                                      | Decided                       | 15 Dec 2026 |
| [D9](D9-service-unavailable-error-code.md) | Add the SERVICE_UNAVAILABLE (503) error code for dependency outages                                                                                       | Decided                       | 15 Dec 2026 |
| [D10](D10-row-level-security.md)           | Row-level security: tenant client is the only tenant layer (Supabase roles bypass RLS); Data API roles' grants revoked by migration                       | Decided                       | 17 Dec 2026 |
| [D11](D11-delete-rules.md)                 | Foreign-key delete rules per table (RESTRICT for history tables); hard delete is an explicit, ordered job                                                 | Decided                       | 15 Dec 2026 |
| [D12](D12-composite-foreign-keys.md)       | Composite foreign keys (business_id, parent_id) between business-owned tables                                                                             | Decided                       | 16 Dec 2026 |
| [D13](D13-secrets-vault.md)                | Secrets vault: AES-256-GCM envelope encryption, master keys in the environment, sealed `secrets` table, Owner + recent sign-in for changes                | Decided                       | 16 Dec 2026 |
| [D14](D14-jobs-and-ai-metering.md)         | Jobs and outbox (tokens minted at send time); AI on our OpenAI key, credits (1 = $0.001), allowance, cost in micro-USD, pause on key errors               | Decided                       | 16 Dec 2026 |
| [D15](D15-idempotency-keys.md)             | Idempotency-Key: per business and user (`idempotency_keys`), global `user_idempotency_keys` for user routes; 2xx stored 24 h; 409 on reuse or in progress | Decided, implemented on day 6 | 16 Dec 2026 |
| [D16](D16-action-gateway-and-approvals.md) | Action gateway and approvals: self-approval for Owner/Admin, autonomy and Autopilot limits, expiry 72 h (setting), safe approve, AI and system rules      | Decided, implemented on day 6 | 16 Dec 2026 |
| [D17](D17-business-brain.md)               | Business Brain: fields as data, accepted value and AI draft kept apart, accept/reject by draft ID, Write with AI rules (Week 2 plan "D8")                 | Decided                       | 18 Dec 2026 |
| [D18](D18-chat-onboarding.md)              | Chat onboarding: scripted questions as data, server-side progress, website scan and confirm card, empty dashboard (Week 2 plan "D9"; wording: Raja)       | Decided (wording pending)     | 18 Dec 2026 |
| [D19](D19-contacts.md)                     | Contacts: consent per channel, lead status, duplicates flagged never merged, custom fields (Week 2 plan "D13"), import and export, new permission keys    | Decided                       | 18 Dec 2026 |
| [D20](D20-file-storage.md)                 | File storage: `packages/storage`, server-chosen keys under `businesses/{businessId}/`, public and private buckets, signed PUT/GET, MinIO locally          | Decided, implemented day 12   | 18 Dec 2026 |
| [D21](D21-media-public-address.md)         | Media public address: `media.<platform-domain>` on R2; temporary R2 public address on staging (Week 2 plan "D10")                                         | Decided                       | 18 Dec 2026 |
| [D22](D22-media-library-ownership.md)      | Media library: Dev B's folders in apps/api and apps/worker, back-relations rule, sharp allowed, no ffmpeg in V1                                           | Decided                       | 18 Dec 2026 |

The Week 2 Backend Plan numbers its own decisions D8–D13; the repo had already used D8–D16. Mapping:
plan D8 → D17, plan D9 → D18, plan D10 → D21, plan D13 → D19; plan D11 and D12 (Meta) get repo numbers
on day 13.
