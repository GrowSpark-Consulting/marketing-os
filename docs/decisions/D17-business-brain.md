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
