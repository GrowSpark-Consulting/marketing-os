# D4: Versions

**Status:** Decided, 15 Dec 2026.

| Tool       | Version                          | Notes                                                                                             |
| ---------- | -------------------------------- | ------------------------------------------------------------------------------------------------- |
| Node.js    | 24 LTS                           | `.nvmrc` = `24`, `"engines": { "node": ">=24" }`, CI on Node 24                                   |
| pnpm       | 11                               | `packageManager` pinned in the root `package.json`; settings in `pnpm-workspace.yaml`             |
| TypeScript | 6.0.x, strict                    | See note below                                                                                    |
| Express    | 5                                |                                                                                                   |
| Prisma     | latest stable at install (day 2) | Multi-file schema in `packages/db/prisma/schema/`                                                 |
| Zod        | 4                                |                                                                                                   |
| PostgreSQL | 17 with pgvector                 | Local: Docker `pgvector/pgvector:pg17`. Staging and production: Supabase (D8)                     |
| Redis      | 7                                | Local: Docker `redis:7`. Staging: Render Key Value (D8). `noeviction` policy (BullMQ requires it) |
| BullMQ     | latest stable at install (day 5) |                                                                                                   |
| ESLint     | 10, flat config                  | with typescript-eslint 8 (type-checked rules) and Prettier 3                                      |
| Vitest     | latest stable at install (day 1) | with Supertest for API tests                                                                      |

**TypeScript note (15 Dec 2026):** TypeScript 7.0 is the latest release, but typescript-eslint
8 (8.75 pinned, 8.76 latest) supports only TypeScript `>=4.8.4 <6.1.0`. We pin TypeScript `~6.0.3`, the newest
version our linter supports, so type-checked lint rules keep working. Move to 7.x when
typescript-eslint supports it.

**Supply-chain note (15 Dec 2026):** pnpm 11 installs only versions published at least one day ago
(`minimumReleaseAge: 1440` in `pnpm-workspace.yaml`). When a brand-new release is blocked, pin the
previous version instead of adding `minimumReleaseAgeExclude` entries. typescript-eslint is pinned
to `~8.75.0` for this reason (8.76.0 was published on 14 Dec).
