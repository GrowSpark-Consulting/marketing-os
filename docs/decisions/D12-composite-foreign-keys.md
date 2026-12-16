# D12: Composite foreign keys between business-owned tables

**Status:** Decided, 16 Dec 2026 (day 2). Applies to Developer A and Developer B from the first
child table (Week 2). Enforced by the schema guard and the migrations test.

## Problem

A plain foreign key `ad_sets.campaign_id → campaigns.id` only checks that the campaign exists, not
that it belongs to the same business. A bug, a raw SQL statement or a job with the wrong context
could link Business A's ad set to Business B's campaign, and the database would accept it. The
tenant client filters by `business_id` on every query, but it does not check the IDs inside
scalar foreign-key columns against the parent's business.

## Decision

1. Every business-owned table that references another business-owned table uses a **composite
   foreign key `(business_id, <parent>_id)`** to a **composite unique `(business_id, id)`** on the
   parent. `business_id` comes first in both. A row can then only point at a parent of its own
   business: the database itself refuses a cross-business link.
2. The parent declares `@@unique([businessId, id])` (in addition to its primary key on `id`).
3. The delete rule is still chosen per table (D11). **`SetNull` and `SetDefault` are not allowed on
   a composite key**: PostgreSQL would also null (or reset) `business_id`, which is NOT NULL. Use
   `Restrict` or `Cascade`; if a child must outlive its parent, clear the reference in the
   application (soft delete) or in the hard-delete job.
4. Not affected: the relation to the tenant root (`businessId → businesses.id`), references from a
   business-owned table to a global table (for example `users`), and references from global tables.

## Prisma pattern

```prisma
model Campaign {
  id         String @id @default(uuid(7)) @db.Uuid
  businessId String @map("business_id") @db.Uuid
  // …
  business Business @relation(fields: [businessId], references: [id], onDelete: Restrict, onUpdate: Restrict)
  adSets   AdSet[]

  @@unique([businessId, id])
  @@map("campaigns")
}

model AdSet {
  id         String @id @default(uuid(7)) @db.Uuid
  businessId String @map("business_id") @db.Uuid
  campaignId String @map("campaign_id") @db.Uuid
  // …
  business Business @relation(fields: [businessId], references: [id], onDelete: Restrict, onUpdate: Restrict)
  // ON DELETE CASCADE (D11): an ad set has no meaning without its campaign. Composite key (D12).
  campaign Campaign @relation(fields: [businessId, campaignId], references: [businessId, id], onDelete: Cascade, onUpdate: Restrict)

  @@index([businessId, campaignId])
  @@map("ad_sets")
}
```

Checked with Prisma 7.10.1: `businessId` may appear in both relations. The migration contains
`FOREIGN KEY ("business_id", "campaign_id") REFERENCES "campaigns"("business_id", "id")`. An optional
parent (`campaignId String?`) works too: PostgreSQL does not check a composite key while any of its
columns is NULL (MATCH SIMPLE).

## Enforcement

- **Schema guard** (`packages/db/src/guards.test.ts`, helper `src/schema-guard.ts`): for every
  relation from a business-owned model to another business-owned model, `fields` must be
  `[businessId, <parentId>]`, `references` `[businessId, id]`, `onDelete` explicit and not
  `SetNull` / `SetDefault`, and the parent must have `@@unique([businessId, id])`. Tested on a
  passing and a failing fixture (`src/schema-guard-fixtures/`).
- **Migrations test** (`migrations.integration.test.ts`): in the real catalog, every foreign key
  between two tables that have `business_id` (other than to `businesses`) is
  `(business_id, x) → (business_id, id)`.

## Consequences

- Each parent carries one extra unique index `(business_id, id)`; it also serves lookups by business.
- Day 2 has no child tables, so no migration is needed now. The first child table in Week 2 adds
  the parent's unique and the composite key in the same migration.
- When Developer B's table references Developer A's table (or the other way round), the parent's
  owner adds `@@unique([businessId, id])` to their own schema file in their own migration first
  (schema files and migrations stay per owner).
