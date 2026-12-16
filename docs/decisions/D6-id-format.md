# D6: ID format

**Status:** Decided, 15 Dec 2026. **Implementation:** day 2.

**Decision:** UUID v7 for every record, never sequential IDs.

**Why:** time-ordered UUIDs index well and are globally unique, so the 5–6 client databases can
merge into the SaaS later without clashes (V1 plan 9.4).

**Day 2 result (15 Dec 2026):** Prisma 7.10 supports v7 natively. Every model uses

```prisma
id String @id @default(uuid(7)) @db.Uuid
```

The generated SQL is `"id" UUID NOT NULL` (a native `uuid` column) with **no database default**:
Prisma generates the v7 ID in the app when it creates the row. PostgreSQL 17 has no built-in
`uuidv7()` (it arrives in PostgreSQL 18), so raw SQL inserts must supply the ID themselves.
