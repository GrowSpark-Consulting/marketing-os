# Contract request: Business Brain (Week 2, day 8)

From: Developer B (web) · To: Developer A (contracts and API) · Status: **open**, 17 Dec 2026

The Week 2 Frontend Plan (day 8) needs the Brain editor: sections, services, offers, audiences,
"AI draft" badges with Accept and Reject. The Week 2 Backend Plan (day 8) says the Brain contracts
land in `packages/contracts/src/shared/` before the endpoints. On `main` (5c734ee) there is no
Brain schema, no `business_brain` table and no Brain route yet.

Until the contract is merged, the web app builds **callback-driven presentation components only**
(`apps/web/src/components/brain/`) against a UI view model, plus a `/design` demo. No endpoint
function, no MSW handler and no `/b/{businessId}/brain` route is added, so nothing in the web app
invents the API shape. When the contract lands, one adapter (`toBrainEditorModel`) maps the
official response to the view model and the route is wired.

**Nothing below is a committed API shape.** Each item is what the screen needs; the names are
suggestions taken from the Week 2 Backend Plan text. Every item is **pending Dev A confirmation**.

---

## 1. Reading the Brain: `GET /businesses/{businessId}/brain`

1. **Sections and fields.** Backend plan day 8: profile, industry, service areas/locations,
   languages, tone (voice, words to use and avoid), goals, brand kit, contact details and opening
   hours, social links, website platform and installed tracking (Pixel, GA4, WhatsApp button).
   Which of these are separate sections in the schema, and what is each field's key and type
   (text, long text, list of strings, choice, URL, phone)? _Pending._
2. **Field status (per field).** The plan says every field records its source (`person` | `ai`),
   status (`accepted` | `draft`), who changed it and when. The editor needs, per field:
   - the accepted value (or null),
   - the pending AI draft value (or null) **separately** from the accepted value, so the accepted
     text stays visible while a draft waits (a draft must never replace it until Accept),
   - `source`, `updatedAt`, `updatedBy` (name or "AI").
     Is the draft stored next to the accepted value, or does a field hold one value with a status?
     _Pending._
3. **Display labels.** Are field labels and section order data in the contract (like the onboarding
   questions on day 10) or does the web app own them? _Pending._
4. **`schemaVersion`**: is it returned with the Brain, and should the web app refuse to edit an
   unknown version? _Pending._
5. **Read-only fields.** Website platform and installed tracking come from the scan (day 9) and are
   "checked without AI": are they read-only in the editor? _Pending._

## 2. Editing sections: `PATCH /businesses/{businessId}/brain/...`

6. **Path and body.** One PATCH per section (`.../brain/sections/{section}`) or one PATCH for the
   whole Brain with partial sections? Is a hand edit always saved as `accepted` + `source: person`?
   _Pending._
7. **Editing a field that has a pending draft.** Does a hand edit discard the draft, keep it, or
   return `CONFLICT`? _Pending._
8. **Concurrency.** Two editors at once: last write wins, or a version/`updatedAt` precondition that
   returns `CONFLICT`? _Pending._
9. **Validation limits** (max lengths, list sizes, URL/phone formats) and the `details` shape of
   `VALIDATION_ERROR`, so the web app shows the message on the right field. _Pending._

## 3. Services, offers, audiences

10. **Routes.** `GET/POST .../brain/services`, `PATCH/DELETE .../brain/services/{id}` (same for
    `offers`, `audiences`)? Are lists paginated (`{ data, nextCursor }`) or returned inside the Brain?
    _Pending._
11. **Item fields.** Plan: services with price (money as `{ amountMinor, currency }`), offers with
    start and end dates, audiences. Exact fields and which are required? Can a service have no price
    ("price on request")? Are offer dates calendar dates (`YYYY-MM-DD`) in the business timezone?
    _Pending._
12. **Item status.** Each item is `draft` or `accepted`. Does an AI-drafted item carry a per-field
    draft (like Brain fields) or is the whole item a draft? _Pending._
13. **Delete.** Soft delete (rule 19) with undo, or hard delete? _Pending._

## 4. Accepting and rejecting AI drafts

14. **Routes.** Plan: "accept or reject AI drafts (one field or all)". Suggested:
    `POST .../brain/drafts/accept` and `.../reject` with `{ fields?: string[], items?: string[] }`
    (empty = all). Exact paths and body? _Pending._
15. **Response.** The updated Brain, or `204`? _Pending._
16. **Idempotency.** Is `Idempotency-Key` accepted on accept/reject (double clicks)? Does accepting
    an already-accepted field return success (idempotent) or `CONFLICT`? _Pending._
17. **Activity.** Accept/reject writes an activity entry (rule 18): confirmed? _Pending._

## 5. Completeness: `GET /businesses/{businessId}/brain/completeness`

18. **Shape.** List of missing required fields (key + section), and a count or percentage? Does a
    field that only has a draft count as missing? _Pending._

## 6. Permissions and errors

19. **Roles.** Plan: PATCH for Owner, Admin, Editor (`drafts.write`); read for every member. Is
    accept/reject of AI drafts also `drafts.write`, or `approvals.decide` (Owner, Admin)? _Pending._
20. **Errors.** `NOT_FOUND` for another business (rule 4), `FORBIDDEN` for Viewer edits,
    `VALIDATION_ERROR`, `CONFLICT`, `SERVICE_UNAVAILABLE`: confirmed? _Pending._

---

## What the web app will do once the contract lands

- Add the Brain functions to `apps/web/src/lib/api/endpoints.ts` (responses parsed with the
  official schemas).
- Add a `brain` MSW group in `apps/web/src/mocks/` that parses its fixtures with the official
  schemas.
- Write `toBrainEditorModel` (contract → view model) with tests, wire `/b/{businessId}/brain` and
  give the "Business Brain" sidebar item its path.
