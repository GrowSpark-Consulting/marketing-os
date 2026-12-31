# D25: Business export and import (design only)

**Status:** Proposed design, 26 Dec 2026 (Day 14, Developer A). Design only: nothing is built this
week. It is built before stage C (the move of client instances into one SaaS), per the Week 2 plan,
day 14. Needs Raja's confirmation of the open points at the end. Week 2 plan day 14
("docs/decisions/business-export.md"); V1 plan 9.3, 9.4 (export/delete business data); CLAUDE.md
rules 2, 3, 9, 17, 18, 19.

## Goal

Move one business, completely and checkably, from one instance (a client's own deployment) to
another (the later SaaS), or keep it as a full backup when a client leaves:

- every business table, in dependency order, with its rows;
- its files, per bucket;
- its vault secrets, usable on the target **without** a plaintext token ever touching disk;
- a manifest (schema version, row counts, checksums) that a dry-run import compares against.

## What is exported

### Tables, in dependency order

**Updated 29 Dec 2026 (D36):** this table is the list in `packages/db/src/business-data/`, the one the deletion of a
business goes by as well. A test compares the two with the schema, so a new table cannot be missed. A parent comes
before every table that points at it. Owner = whose schema file.

| #   | Table                         | Owner | Notes                                                                                                                                                                                                                    |
| --- | ----------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `businesses`                  | A     | The one row; its `id` is the business ID                                                                                                                                                                                 |
| 2   | `business_settings`           | A     |                                                                                                                                                                                                                          |
| 3   | `feature_flags`               | A     |                                                                                                                                                                                                                          |
| 4   | `memberships`                 | A     | Needs the referenced `users` (global): see "Users"                                                                                                                                                                       |
| 5   | `invitations`                 | A     | Only pending ones carry meaning; token hashes are useless on the target (new links must be sent)                                                                                                                         |
| 6   | `ai_notice_preferences`       | A     | → memberships                                                                                                                                                                                                            |
| 7   | `notifications`               | A     | → memberships                                                                                                                                                                                                            |
| 8   | `notification_preferences`    | A     | Week 6 (D41). → memberships                                                                                                                                                                                              |
| 9   | `secrets`                     | A     | Re-encrypted for the target key (see "Vault secrets")                                                                                                                                                                    |
| 10  | `business_brain`              | A     |                                                                                                                                                                                                                          |
| 11  | `brain_services`              | A     |                                                                                                                                                                                                                          |
| 12  | `brain_offers`                | A     |                                                                                                                                                                                                                          |
| 13  | `brain_audiences`             | A     |                                                                                                                                                                                                                          |
| 14  | `brain_field_writes`          | A     |                                                                                                                                                                                                                          |
| 15  | `brain_drafts`                | A     |                                                                                                                                                                                                                          |
| 16  | `brain_brochures`             | A     | Files: `brochures` area (files-private)                                                                                                                                                                                  |
| 17  | `brain_website_scans`         | A     |                                                                                                                                                                                                                          |
| 18  | `brain_sources`               | A     | → brochures, scans                                                                                                                                                                                                       |
| 19  | `brain_found_items`           | A     | → brochures, scans                                                                                                                                                                                                       |
| 20  | `brain_chunks`                | A     | Vectors exported as-is **only if** the target's embedding model and dimension match; otherwise skipped and rebuilt (see below)                                                                                           |
| 21  | `business_onboarding`         | A     |                                                                                                                                                                                                                          |
| 22  | `approvals`                   | A     | History: Restrict (D11)                                                                                                                                                                                                  |
| 23  | `scheduled_tasks`             | A     | → approvals (`approval_id`; day 15 also `pending_approval_id`). Queue job IDs are not portable: on import every task still `scheduled` gets a new run through `queueTaskRun` (day 15: the row stays the source of truth) |
| 24  | `connected_accounts`          | A     | → secrets. **Cycle** with connected_assets (default ad account and Page): insert with the two default columns null, then the assets, then set the defaults                                                               |
| 25  | `connected_assets`            | A     | → connected_accounts                                                                                                                                                                                                     |
| 26  | `campaign_drafts`             | A     | Day 17. Holds Meta's ad account, location and interest IDs, no key to connected_assets                                                                                                                                   |
| 27  | `meta_ad_images`              | A     | Day 18. Which images Meta already has, per ad account: `image_hash` stays valid                                                                                                                                          |
| 28  | `meta_ad_videos`              | A     | Day 22. The same for videos; one that is not `ready` is sent again                                                                                                                                                       |
| 29  | `campaigns`                   | A     | Day 19. → campaign_drafts, approvals, scheduled_tasks. Restrict: history. `job_id` and the lease are not portable: cleared on import; one in progress becomes `failed` and is retried by a person                        |
| 30  | `ad_sets`                     | A     | Day 19. → campaigns                                                                                                                                                                                                      |
| 31  | `ad_creatives`                | A     | Day 19. → campaigns                                                                                                                                                                                                      |
| 32  | `ads`                         | A     | Day 19. → ad_sets, ad_creatives. `id` is the `utm_content` of landing pages: kept                                                                                                                                        |
| 33  | `ad_metrics_daily`            | A     | Day 20. → campaigns. Kept: Meta corrects only the last days, and the monthly limit is measured with it                                                                                                                   |
| 34  | `business_metrics_daily`      | A     | Week 8 (D45). → campaigns. The rows of module `contacts` can be worked out again; what the modules reported cannot                                                                                                       |
| 35  | `contact_custom_fields`       | A     |                                                                                                                                                                                                                          |
| 36  | `contact_tags`                | A     |                                                                                                                                                                                                                          |
| 37  | `contacts`                    | A     |                                                                                                                                                                                                                          |
| 38  | `contact_touches`             | A     | Week 5. Append-only. → contacts, campaigns, ads. **Cycle** with contacts (first and last touch): the four touch columns of contacts are filled after the touches are in                                                  |
| 39  | `contact_tag_links`           | A     | → contacts, tags                                                                                                                                                                                                         |
| 40  | `contact_consents`            | A     | Append-only proof: exported unchanged                                                                                                                                                                                    |
| 41  | `contact_events`              | A     | Timeline                                                                                                                                                                                                                 |
| 42  | `contact_duplicates`          | A     |                                                                                                                                                                                                                          |
| 43  | `contact_imports`             | A     | Rows kept (history); their files are temporary and not exported (`storage_key` / `error_report_key` set to null on import)                                                                                               |
| 44  | `contact_import_issues`       | A     | → contact_imports                                                                                                                                                                                                        |
| 45  | `contact_exports`             | A     | Rows kept (history, who exported what); files not exported (`storage_key` null on import)                                                                                                                                |
| 46  | `contact_segments`            | A     | Week 5. The rules hold IDs of tags, fields, campaigns and ads: kept, because IDs are kept                                                                                                                                |
| 47  | `segment_snapshots`           | A     | Week 5. → contact_segments                                                                                                                                                                                               |
| 48  | `segment_snapshot_recipients` | A     | Week 5. → segment_snapshots, contacts                                                                                                                                                                                    |
| 49  | `lead_forms`                  | A     | Day 16. Meta form IDs kept (the forms live on the Page, not in our database)                                                                                                                                             |
| 50  | `meta_leads`                  | A     | Day 16. → contacts, lead_forms. Personal data, like contacts                                                                                                                                                             |
| 51  | `meta_lead_payloads`          | A     | Day 16. → meta_leads. Raw answers kept 30 days (plan D18): exported with `expires_at` unchanged; the target's clean-up deletes them on time                                                                              |
| 52  | `website_leads`               | A     | Day 23. → contacts, campaigns, ads. Personal data, like contacts. `submission_id`, `site_id` and `form_id` are the website module's IDs, kept as they are                                                                |
| 53  | `lead_replies`                | A     | Week 7. → contacts. The instant reply to a lead: status, channel and times. `lead_id` is a Meta or website lead                                                                                                          |
| 54  | `domain_claims`               | A     | Week 6 (D38). Unique across all businesses of an instance. On import every address starts again as `claimed`, and one that somebody has there is left out and reported                                                   |
| 55  | `approved_plans`              | A     | Week 6 (D40). → approvals. `plan_id` is the module's ID, kept as it is                                                                                                                                                   |
| 56  | `approved_plan_items`         | A     | Week 6 (D40). → approved_plans                                                                                                                                                                                           |
| 57  | `ai_usage`                    | A     | History                                                                                                                                                                                                                  |
| 58  | `activity_log`                | A     | History, append-only (rule 18). Imported unchanged plus one new entry `business.imported` on the target                                                                                                                  |
| 59  | `media_folders`               | B     |                                                                                                                                                                                                                          |
| 60  | `media_assets`                | B     | → media_folders. Files: `media` area (media-public); `media-incoming` objects are not exported (unfinished uploads)                                                                                                      |
| 61  | `sites`                       | B     | Week 4 (website). Its free address is in `domain_claims`                                                                                                                                                                 |
| 62  | `site_pages`                  | B     | → sites. Draft pages with their sections (JSON)                                                                                                                                                                          |
| 63  | `section_templates`           | B     | Week 4. Sections the business saved                                                                                                                                                                                      |
| 64  | `site_versions`               | B     | → sites. History: published versions. Files: the snapshot in the `sites-published` area                                                                                                                                  |
| 65  | `site_generations`            | B     | → sites. Runs of the AI site generation                                                                                                                                                                                  |
| 66  | `site_domains`                | B     | → sites. On import every domain starts again unverified and not live                                                                                                                                                     |
| 67  | `forms`                       | B     | Week 4. Forms used on sites                                                                                                                                                                                              |
| 68  | `form_submissions`            | B     | → forms, sites. Personal data: answers; IP and browser cleared after 90 days                                                                                                                                             |

### Not exported

| What                                                                                           | Why                                                                                                    |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `idempotency_keys`, `user_idempotency_keys`                                                    | Request replay protection for 24 hours; meaningless on another instance (D15)                          |
| `meta_connect_states`                                                                          | One-time sign-in states, valid 10 minutes                                                              |
| `outbox_events`                                                                                | Transient. The export waits until the business has no unsent row (see "Freeze")                        |
| `metrics_refresh_marks` (Week 8)                                                               | Days whose numbers are to be worked out again. The import of contacts and touches writes its own (D45) |
| `event_deliveries` (Week 7)                                                                    | Events on their way to our own jobs, and what became of them; local to the instance (D43)              |
| files-temp (`imports/`, `import-reports/`, `exports/`)                                         | Temporary by design (D20 update): deleted after 1 or 7 days anyway                                     |
| `media-incoming` objects                                                                       | Unchecked uploads in progress                                                                          |
| Global tables: `platform_settings`, `ai_model_defaults`, `ai_feature_tiers`, `action_policies` | The target has its own (seeded by migrations)                                                          |
| `meta_data_deletions`                                                                          | Global, per Meta user, not per business (D23)                                                          |
| `meta_metric_explanations` (day 21)                                                            | AI answers kept for 24 hours (D31)                                                                     |
| `webhook_events` (day 16)                                                                      | 30-day record of Meta's webhook calls, to ignore retries; local to the instance                        |

### Users (global)

`users` is global, but memberships, invitations, approvals and the activity log point at user IDs.
The export includes the user rows referenced by the business (ID, email, name; **not** the sign-in
provider's user ID as a key). On import, each is matched on the target by **verified email**: an
existing user keeps the target's ID and every reference is rewritten; a missing one is created
without a sign-in identity and is linked at first sign-in (the target is another Clerk instance, so
provider user IDs differ). Open point 2.

### Files, per bucket

| Bucket        | Areas exported   | Key on the target                                |
| ------------- | ---------------- | ------------------------------------------------ |
| media-public  | `media`          | Same key (`businesses/{businessId}/media/…`)     |
| files-private | `brochures`      | Same key (`businesses/{businessId}/brochures/…`) |
| files-private | `media-incoming` | Not exported                                     |
| files-temp    | all              | Not exported                                     |

Business IDs and row IDs are UUID v7 and are kept, so keys stay valid and no row needs rewriting.
The public media address changes with the instance (D21), but URLs are built by the server from the
key, never stored, so nothing to rewrite.

## Archive format

```
export-<businessId>-<UTC timestamp>/
  manifest.json
  tables/01-businesses.ndjson … 38-media_assets.ndjson   (one JSON object per row, columns in schema order, sorted by id)
  files/<bucket kind>/<key>                              (media-public/…, files-private/…)
  secrets.ndjson                                         (target-key ciphertext only)
```

- **manifest.json**: `formatVersion` (1); `schemaVersion` = the last applied migration name (an import
  into a different migration set is refused); `exportedAt`; source instance name; `businessId`;
  per table: name, owner, row count, SHA-256 of the file; per file: bucket kind, key, size,
  SHA-256; secrets: count and the target key version they were sealed for; the list of excluded
  tables with the reason; the exporter's commit.
- Row checksums are computed on a canonical form (sorted keys, ISO 8601 UTC timestamps, bigint as
  string, vectors as text) so the same rows always give the same checksum.
- **The archive holds personal data** (contacts, consent proof). It is encrypted as a whole
  (AES-256-GCM with a one-time archive key shown once to the operator) and stored only in a private
  location agreed per move. Never in the repository, never in a temp bucket, never attached to email.

## Vault secrets

- The export runs with the **source** master keys (`VAULT_MASTER_KEYS`, as always) and, for this run
  only, the **target** instance's active master key passed in the process environment
  (`EXPORT_TARGET_VAULT_KEY=<version>:<key>`), never written to disk or logs.
- For each secret of the business: `vault.get` decrypts in memory → a new data key is sealed for the
  target master key → only the target-key ciphertext, its key version and the secret's metadata
  (kind, status, IDs) are written. The plaintext exists only in process memory, for one secret at a
  time, and is dropped right away. No API, no log, no Sentry event ever sees it (rule 9).
- Revoked secrets are exported as metadata only (no ciphertext).
- The import writes the rows through the vault store unchanged (they are already sealed for the
  target), then checks one `describe` per secret. A Meta token that has expired meanwhile simply
  shows "needs reconnect" on the target, as today.
- Lives in `packages/vault` (the only code that may read the sealed columns, D13). It needs Owner +
  recent sign-in on the source **and** a platform operator on the target (open point 3).

## Freeze

1. The Owner (re-login) starts the export; the business is set **read-only** (a business setting
   that the API and the gateway check): writes answer 409 `business_read_only`, scheduled tasks are
   paused, AI is paused.
2. The exporter waits until the business has no unsent `outbox_events` and no running job.
3. Export, then the business stays read-only on the source until the move is confirmed or cancelled.

## Dry-run import (local)

`pnpm business:import -- --archive <path> --dry-run` (to build):

1. Starts from an **empty local database** at the manifest's `schemaVersion` (Docker,
   `pnpm db:reset` + migrations) and local MinIO.
2. Imports tables in manifest order inside one transaction per table, files into MinIO, secrets
   through the vault store with a local copy of the target key.
3. Recomputes every table's row count and canonical checksum **from the database** and every file's
   SHA-256 **from storage**, and compares with the manifest. Any difference fails with the table or
   key named (no values printed).
4. Runs the isolation check: every imported row has the business ID of the manifest; no key outside
   `businesses/{businessId}/`.
5. Prints a report; nothing is kept. Only after a clean dry run does the real import run on the
   target, followed by the same comparison there.

## What every module must do for a new table (both developers)

- A new business table is added to the **export registry** (`packages/db/src/business-data/`, D36,
  to build) in the same pull request: table name, owner, position after its parents, files it owns
  (area), and either "export" or "exclude" with the reason.
- A guard test (to build with the registry) fails CI when a model with `businessId` is missing
  from the registry, like the schema guard for `business_id`.
- Files: only areas from `STORAGE_AREAS`; durable files in files-private / media-public, temporary
  ones in files-temp (D20 update). A new durable area must say whether it is exported.
- Cycles between tables (like connected accounts and assets) are declared in the registry with the
  columns filled in a second pass.
- Developer B: media tables are covered above; every later B table (website, forms, WhatsApp, email,
  social…) follows the same rule.

## Open points (for Raja and the team)

1. **When** this is built: before stage C (the Week 2 plan says so). No date yet.
2. **Users across sign-in instances**: matching by verified email (above) is the proposal; confirm.
3. **Who may run an import on the target**: a platform operator role does not exist yet (only
   business roles). Proposal: a CLI run by Developer A with the target's environment, logged.
4. **Activity log size**: exported in full. If a business has years of entries, a cut-off date could
   be agreed; the proposal is "everything" (rule 18: append-only, nothing dropped).
