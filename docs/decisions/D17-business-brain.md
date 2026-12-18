# D17: Business Brain: fields, AI drafts, items and Write with AI

**Status:** Decided, 18 Dec 2026 (Week 2, day 8). This is the Week 2 Backend Plan's decision "D8"
(Brain with AI drafting, Raja 10 and 14 Dec); repo numbers D8–D16 were already taken.

**Contract:** `packages/contracts/src/shared/brain.ts`, `brain-sources.ts` (found items, brochure).

## Decision

1. **Fields are data.** `BRAIN_FIELDS` lists every field (key `section.name`, type, label, required,
   recommended, `aiWritable`, `readOnly`, limits, choice list). The web app renders the editor from it;
   labels and section order (`BRAIN_SECTIONS`) are data. `schemaVersion` (now 1) is returned with the
   Brain; a client that does not know the version shows the Brain read-only.
2. **Accepted value and AI draft are stored separately.** Each field has an accepted `value` (with
   `source: person | ai`, `updatedAt`, `updatedBy`) and at most one pending `draft` (with its own ID).
   A draft never replaces the accepted value until accepted. Modules read accepted values only;
   drafts are never embedded into search memory.
3. **Hand edits** (one `PATCH …/brain` with only the changed fields; `null` clears) are saved as
   accepted, `source: person`, and discard the field's pending draft. Last write wins per field.
   Read-only fields (`website.*`: platform, Pixel, GA4, WhatsApp button) are set only by the scan.
4. **Accept and reject** by draft ID (fields) or item ID, or `{ all: true }`. Owner, Admin and Editor
   (`drafts.write`), not `approvals.decide`: Brain drafts are drafts, not gateway approvals. A draft
   replaced in the meantime answers 409 `draft_superseded` (never accepted unseen); deciding an
   already-decided draft the same way succeeds and changes nothing. Idempotency-Key accepted.
5. **Services, offers, audiences** are separate lists (cursor-paginated, oldest first), each item
   `accepted` or `draft` as a whole. A hand edit of a draft item accepts it (`source: person`).
   Money as minor units + currency; a service may have no price (`priceNote`). Offer dates are
   calendar dates in the business timezone, both inclusive. Soft delete with restore for 30 days.
   Limits (data): 100 services, 50 offers, 20 audiences.
6. **Completeness:** a field with only a draft counts as missing. Required = the four required
   onboarding answers (business name, industry, description, main goal); recommended fields feed the
   dashboard's next steps.
7. **Write with AI** (`POST …/brain/fields/{fieldKey}/write`, optional instruction ≤ 200 characters):
   light task `brain.write`, high priority, returns `{ jobId }`; the job status carries an optional
   `draft` (`result.text` is unchanged). Only on `aiWritable` fields: never on the business name,
   links, phone numbers, emails, testimonials, brand assets or scanned fields. One AI write per field
   at a time (409 `ai_write_in_progress` with the job ID); a finished write replaces that field's
   pending draft. "Nothing to write" is a `completed` job with `draft: null`. Brain items get no
   Write with AI in V1.
8. **Found items** (website scan and brochure share one shape and one card): typed values per target
   (field or new item), confidence `high | low`, the field's current accepted value, and a default
   tick that is true only for high-confidence items whose field is empty: "please check" items and
   conflicts start unticked. Nothing is accepted before confirm. Values are never invented.
9. Every Brain change writes an activity entry; AI-written content carries `source: ai`.

## Consequences

- Day 8 schema: `business_brain` (one row, accepted values), drafts in their own table with status
  (pending, accepted, rejected, superseded), `brain_services`, `brain_offers`, `brain_audiences`.
- The job-status `draft` field starts optional (Dev B's mocks), like the estimate fields (D14).

## Day 8 implementation notes (18 Dec 2026)

- **Storage:** accepted field values are one JSON object in `business_brain.fields` (key →
  `{ value, source, updatedAt, updatedByType, updatedByUserId }`, read defensively by
  `readStoredBrainFields` in packages/core); every write is a serializable read-modify-write. Drafts
  are rows of `brain_drafts`; at most one pending draft per field is enforced by a partial unique
  index. Brain tables cascade from `businesses` (Brain content, not history; D11).
- **Brain row:** created with the business. Businesses made before day 8 get theirs on first use
  (GET or a change), so no backfill script is needed.
- **Search memory:** `brain_chunks` holds pieces (at most 1,500 characters) of accepted fields and
  accepted, not-deleted items, with a SHA-256 of the text and the `<provider>/<model>` that embedded
  it. Every accepted change queues `brain.changed` through the outbox; the job embeds only pieces
  whose text or model changed (task `memory.embed`, light, metered) and replaces them. Drafts are never
  read by the job. Search filters by `business_id` and by model in every statement.
- **No vector index (HNSW):** Prisma 7.10 cannot describe an HNSW index, so one added in SQL shows as
  migration drift and fails CI. Search is exact cosine distance over one business's chunks (at most a
  few hundred rows per business), so an index adds nothing in V1. Revisit if a business ever has many
  thousands of chunks.
- **pgvector** lives in the `extensions` schema (as on Supabase). The day 8 migration creates the
  schema and moves the extension there if it was elsewhere (a no-op on Supabase); SQL names it
  (`extensions.vector`, `OPERATOR(extensions.<=>)`) and never depends on `search_path`.
- **Fake provider:** without `OPENAI_API_KEY` (local, tests, staging for now) embeddings are
  deterministic 1,536-number vectors built from the words of the text, so search works and shared
  words rank closer. They are stored as `fake/<model>`, so switching to OpenAI re-embeds everything
  on the next change.
- **Activity actions:** `brain.updated`, `brain.draft_accepted`, `brain.draft_rejected`,
  `brain.item_created`, `brain.item_updated`, `brain.item_deleted`, `brain.item_restored`.
- **Item path IDs** are named per kind (`:serviceId`, `:offerId`, `:audienceId`) so the isolation
  suite tests each kind against a real row of another business.

## Day 9 implementation notes (18 Dec 2026)

- **Tables** (`a-brain.prisma`, all cascading from `businesses`; children use composite keys, D12):
  `brain_website_scans`, `brain_brochures`, `brain_sources` (Prisma model `BrainSourceText`, because
  the enum `BrainSource` already exists), `brain_found_items`, `brain_field_writes` (the Write with
  AI lock). CHECKs in the migration: exactly one parent (scan or brochure) on source text and found
  items, `failure_reason` set if and only if failed, target type, size. One active lock per field is
  a partial unique index. AI task rows (data, in the migration): `brain.write` light 1 credit,
  `brain.scan` and `brain.extract` medium 10 credits, all `gpt-6.2-sol`.
- **Found items are not values.** `brain.draft` writes found items only. `selected` and
  `currentValue` are worked out when the card is read (`apps/api/src/services/found-items.ts`,
  shared by brochures and, from day 10, the website scan). Confirm saves the ticked items as
  accepted, `source: ai`. Two ticked items for one field are a 400 (`field_repeated`), unknown IDs a
  400 (`unknown_item`), and too many items a 409 (`limit_reached`).
- **Pattern facts never come from the AI:** links, phone and WhatsApp (E.164 with the business
  country, libphonenumber-js), email, tracking, platform and theme colours are read from the page.
  The AI answers in a strict JSON schema (Responses API structured output). Each part is validated
  against the Brain schemas; one retry, then the valid part is saved. Page and file text is quoted
  between markers as untrusted data, and markers inside it are neutralised.
- **Without AI:** a website scan still completes with its pattern items, so onboarding never stops. A
  brochure fails with `extraction_failed`, because without AI it has nothing to show.
- **Write with AI** is the gateway action `brain.write_field` (`drafts.write`, `ai.admit` in
  `check`). The lock row is written in the transaction that queues the job, through the gateway's new
  `inTransaction` hook. The user's instruction stays in the lock row, never in the job payload
  (rule 8). A lock whose job finished or disappeared is taken over.
- **Priorities:** background Brain jobs (`brain.changed`, `brain.draft`) carry
  `BACKGROUND_PRIORITY`. BullMQ runs jobs without a priority first, so Write with AI (no priority)
  never waits behind a scan.
- **Activity actions:** `brain.draft_written`, `brain.scan_completed`, `brain.scan_failed`,
  `brain.brochure_added`, `brain.brochure_ready`, `brain.brochure_failed`, `brain.brochure_deleted`,
  `brain.found_items_confirmed`. The file name is never in the metadata.
