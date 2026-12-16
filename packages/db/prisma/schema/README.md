# Prisma schema (multi-file)

Prisma is set up on day 2 (Week 1 plan). Schema files are split by owner
(`docs/DEV-A-EXECUTION-PLAN.md` section 0, item 4):

- `a-*.prisma`: Developer A's models (platform, Brain, AI, contacts, approvals, Meta, …).
- `b-*.prisma`: Developer B's models (media, website, domains, forms, messaging, social, …).

Rules:

- Edit only your own files. Never edit the other developer's schema files or migrations.
- If a change needs both A and B tables, split it into two migrations, one per owner.
- Before merging a migration: rebase on `main`, regenerate the migration, and let CI check that
  all migrations apply in order to an empty database.
- Every business-owned model has `businessId`; global models are listed in `docs/global-tables.md`.
- A business-owned model that references another business-owned model uses a composite foreign key
  `(businessId, parentId)` to the parent's `@@unique([businessId, id])` (D12). If the parent is in
  the other developer's file, its owner adds that unique in their own migration first.
