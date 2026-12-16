# Decision records

One short file per decision. A decision here overrides the PDFs in `docs/` where they differ;
when a decision changes, update the file (with the date) and note it in the week summary.

| #                                          | Decision                                                                                                                                   | Status                                          | Date        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- | ----------- |
| [D1](D1-sign-in-provider.md)               | Sign-in provider: Clerk                                                                                                                    | Decided                                         | 15 Dec 2026 |
| [D2](D2-team-roles.md)                     | Team roles: Owner, Admin, Editor, Viewer                                                                                                   | Decided                                         | 15 Dec 2026 |
| [D3](D3-repository.md)                     | One private monorepo; merge only through PRs with green CI                                                                                 | Decided                                         | 15 Dec 2026 |
| [D4](D4-versions.md)                       | Versions: Node 24 LTS, TypeScript 6.0 strict, Express 5, Prisma, Zod 4, PostgreSQL 17, BullMQ, pnpm 11                                     | Decided                                         | 15 Dec 2026 |
| [D5](D5-business-in-url.md)                | The API knows the business from the URL                                                                                                    | Decided                                         | 15 Dec 2026 |
| [D6](D6-id-format.md)                      | UUID v7 for every record                                                                                                                   | Decided, implemented on day 2                   | 15 Dec 2026 |
| [D7](D7-environments.md)                   | Environments: local, staging, production                                                                                                   | Decided                                         | 15 Dec 2026 |
| [D8](D8-database-and-redis-hosting.md)     | Database on Supabase Postgres (Singapore); Redis on Render Key Value                                                                       | Decided                                         | 15 Dec 2026 |
| [D9](D9-service-unavailable-error-code.md) | Add the SERVICE_UNAVAILABLE (503) error code for dependency outages                                                                        | Decided                                         | 15 Dec 2026 |
| [D10](D10-row-level-security.md)           | Row-level security: spike works with a non-owner role and SET LOCAL; not enabled yet, tenant client stays mandatory                        | Spike done; re-decide after Supabase role check | 15 Dec 2026 |
| [D11](D11-delete-rules.md)                 | Foreign-key delete rules per table (RESTRICT for history tables); hard delete is an explicit, ordered job                                  | Decided                                         | 15 Dec 2026 |
| [D12](D12-composite-foreign-keys.md)       | Composite foreign keys (business_id, parent_id) between business-owned tables                                                              | Decided                                         | 16 Dec 2026 |
| [D13](D13-secrets-vault.md)                | Secrets vault: AES-256-GCM envelope encryption, master keys in the environment, sealed `secrets` table, Owner + recent sign-in for changes | Decided                                         | 16 Dec 2026 |
