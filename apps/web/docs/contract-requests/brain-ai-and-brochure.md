# Contract request: Brain Write with AI, brochure upload, website scan and the confirm card (Week 2, day 9)

From: Developer B (web) · To: Developer A (contracts and API) · Status: **open**, 17 Dec 2026

The Week 2 Frontend Plan (day 9, built on day 10's screens) needs:

- "Write with AI" on every Brain field (polls the job; the result is an unaccepted draft);
- brochure upload straight to R2;
- the confirm card: found items grouped, each with a tick and an edit, "please check" on unsure
  items, nothing saved until Confirm.

On `main` (8814196) there is no Brain, scan, brochure, upload, R2 or extraction contract in
`packages/contracts/src/shared/`, no matching route in `apps/api`, no table in
`packages/db/prisma/schema/` and no Brain task in `packages/ai`. The Brain contract itself is still
open (`brain.md`).

Until these land, the web app builds **callback-driven components only**: no endpoint function, no
MSW handler, no route. Their props are UI types; one adapter per contract will map the official
shapes to them.

**Nothing below is a committed API shape.** Names come from the Week 2 Backend Plan (day 9) and are
**pending Dev A confirmation**.

---

## 1. Write with AI on a Brain field

The plan: `POST /businesses/{id}/brain/fields/{field}/write` with an optional instruction queues a
high-priority AI job and returns a job ID; the result arrives as a draft for that field.

1. **Route, body and response.** Exact path; is the field addressed by key, by `section.key`, or by
   ID? Body `{ instruction?: string }`: max length? Response `{ jobId }` like `aiTestResponseSchema`?
   _Pending._
2. **Items.** Does Write with AI also work on a service, offer or audience (for example its
   description), and with which route? _Pending._
3. **Job result.** `jobStatusSchema.result` is `{ text } | null` today (the AI test). For a Brain
   write, does the job result carry the draft, or does the client re-read the Brain
   (`GET .../brain`) after `completed` and find the draft on the field? _Pending._
4. **Empty result.** When the AI has nothing to write (too little in the Brain), is that a
   `completed` job with no draft, a `failed` job with a `failureCode` (which one?), or a 4xx? _Pending._
5. **Existing draft.** Does a new Write with AI replace a pending draft on the field, or return
   `CONFLICT`? _Pending._
6. **Task, tier and estimate.** Task name (for `POST .../ai/estimate` and the heavy-task notice):
   `brain.write`? Light tier, so no notice? _Pending._
7. **Which fields.** Every field, or not the scanned ones (platform, tracking) and not links, phone
   numbers and emails (the plan says these are "read by pattern, not guessed by AI")? The web app
   currently offers it on text, long-text and list fields that are not read-only, and not on URL
   fields. _Pending._
8. **Role.** `drafts.write` (Owner, Admin, Editor)? _Pending._

## 2. Brochure upload to R2

The plan (day 9): PDF, DOCX or TXT up to 10 MB through a signed R2 upload; the worker extracts the
text; a scanned PDF with no text returns a clear message. Day 12 (A): shared R2 signing and the
`businesses/{businessId}/…` key prefix.

9. **Signing route.** Path and body (file name, content type, size?). Response: upload URL, method
   (`PUT` or `POST` form), required headers, expiry, and an upload ID (never a raw storage key the
   client must keep secret)? _Pending._
10. **Formats and size.** Exact accepted content types and extensions, and the size limit, as data
    in the contract (so the web app does not hard-code them)? _Pending._
11. **Completion.** After the browser uploads to R2, which call tells the API the upload is done and
    starts extraction? Does it return a job ID? _Pending._
12. **CORS.** Is the R2 bucket's CORS set for the web app's origins (local, preview, staging,
    production) so the browser can upload directly? _Pending._
13. **Errors.** Codes for: file too large, wrong type (checked on the real file type, not the name),
    signed URL expired, scanned PDF with no text, extraction failed. Which can be retried with the
    same upload, and which need a new upload? _Pending._
14. **Cancel.** Can an upload or extraction be cancelled, and is a half-finished upload cleaned up?
    _Pending._

## 3. Found items (website scan and brochure): the confirm card

The plan: `GET /businesses/{id}/onboarding/scan` returns found items grouped for the card;
`POST .../onboarding/scan/confirm` saves the ticked or edited items as accepted and drops the rest.
Each found value is marked high or low confidence; low shows "please check".

15. **Same card for the brochure?** Does a brochure extraction use the scan's routes, or its own
    (`.../brain/brochures/{id}/items`, `.../confirm`)? _Pending._
16. **Groups.** Are groups (and their order and labels) data from the API, or fixed in the
    contract? The V1 plan lists: name, logo, colours and fonts, tagline and description; services,
    products, prices and offers; phone, email, WhatsApp, address and hours; social links;
    languages, areas served, testimonials, tone, industry. _Pending._
17. **Item shape.** ID, target Brain field (or item kind), label, value, confidence
    (`high` | `low`), source (page URL or file name)? Is every value a string, or are some typed
    (a service with a price in minor units, a list, opening hours, a colour, a logo image)? _Pending._
18. **Default tick.** Are all items ticked by default, or only high-confidence ones? The web app
    currently ticks high-confidence items and leaves "please check" items unticked, so an unsure
    value is never saved without the user choosing it. _Pending (product: Raja)._
19. **Confirm body.** `{ items: [{ id, value? }] }`: only ticked items, with the edited value when
    changed? Validation per item (`VALIDATION_ERROR` `details` keyed by item ID)? _Pending._
20. **Idempotency.** Is `Idempotency-Key` accepted on confirm (double clicks, retries after a network
    error)? What does a second confirm of the same scan return? _Pending._
21. **Conflicts.** Drafts "never overwrite an accepted value". If a found item targets a field that
    already has an accepted value, is it shown on the card (with the current value), or left out?
    _Pending._
22. **Response.** The updated Brain, a count, or `204`? _Pending._
23. **Role.** `drafts.write`? _Pending._

---

## What the web app will do once these land

- Add the functions to `apps/web/src/lib/api/endpoints.ts`, parsed with the official schemas, and
  an MSW group whose fixtures are parsed with those schemas.
- Write with AI: start the job through `useAiTask` (heavy-task notice if the tier needs it), poll it
  with `pollJob`, then show the draft through the existing `onWriteWithAi` callback.
- Brochure: implement `onUpload` (sign, upload with progress, complete), poll extraction, then show
  the confirm card from the official item shape.
