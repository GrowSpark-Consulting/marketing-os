# Contract request: Contacts core (Week 2, day 11)

From: Developer B (web) · To: Developer A (contracts and API) · Status: **open**, 17 Dec 2026

The Week 2 Frontend Plan (day 11) needs the contact list with search and filters, the contact page
with its timeline, the lead status control, the consent display and the duplicate review. The
Week 2 Backend Plan (day 11) puts the contacts core with Dev A: endpoints, tags, custom field
definitions (D13), consent with `consent.check`, lead status and duplicate flags. On `main`
(cbcebdf) there is no contacts contract, schema, table or route yet.

Until the contract is merged, the web app builds **callback-driven presentation components only**
(`apps/web/src/components/contacts/`) against a UI view model (`contact-model.ts`), plus a
`/design` demo. No endpoint function, MSW group or `/b/{businessId}/contacts` route is added, so
nothing in the web app invents the API shape. When the contract lands, one adapter maps the
official responses to the view model and the routes are wired.

**Nothing below is a committed API shape.** The names are suggestions taken from the Week 2
Backend Plan text and the view model. Every item is **pending Dev A confirmation**.

---

## 1. List: `GET /businesses/{businessId}/contacts`

1. **Query parameters.** Plan: search (name, phone, email) and filters (tag, source, lead status,
   city, created date), cursor pagination. Suggested: `?q=&tag=&source=&leadStatus=&city=&createdFrom=&createdTo=&cursor=&limit=`.
   Are `createdFrom`/`createdTo` calendar days in the business timezone (the web sends
   `YYYY-MM-DD`), or UTC timestamps? Is `createdTo` inclusive? Can `tag` be repeated? _Pending._
2. **Search.** Does `q` match a phone typed as `98765 43210` or `+91 98765…` (normalised before the
   trigram search)? Minimum length? _Pending._
3. **Sort order.** Newest first by `createdAt`? Any other sort the list should offer? _Pending._
4. **Row fields.** The list shows: id, name, phone (E.164), email, city, source, lead status,
   customer value (money), tags, `createdAt`, and whether the contact has an **open duplicate
   flag**. Is that flag on the list row (e.g. `hasOpenDuplicate`) or only on the review list?
   _Pending._
5. **Tags for the filter.** Is there `GET …/contacts/tags` (all tags in the business), or should the
   web build the list another way? _Pending._
6. **Source values.** The view model uses `manual`, `import`, `form`, `ad_lead`, `chat`. What is the
   real enum? _Pending._

## 2. One contact: `GET /businesses/{businessId}/contacts/{contactId}`

7. **Timeline.** Inside the contact (first page) or a separate paginated
   `GET …/contacts/{id}/timeline` (`{ data, nextCursor }`)? Newest first? What event kinds exist,
   and does each come with a display sentence, or does the web build it from a `type` + fields?
   _Pending._
8. **Actor.** Does each timeline event carry the actor (member name, "AI", "System")? _Pending._
9. **Another business's or a deleted contact:** 404 `NOT_FOUND` for both (CLAUDE.md rule 4)?
   _Pending._

## 3. Create and edit: `POST …/contacts`, `PATCH …/contacts/{id}`

10. **Body.** `{ name?, phone?, email?, city? }`, at least one of phone or email? Is a contact with
    neither refused? _Pending._
11. **Normalisation errors.** When a phone cannot be normalised to E.164, is it
    `VALIDATION_ERROR` with `details.issues[{ path: ['phone'], code, message }]` (as for AI)? The
    form shows `message` on the field whose `path[0]` matches. _Pending._
12. **Duplicate on save.** Does the save response say a duplicate flag was created (so the page can
    show the banner at once), or does the web read it on the next GET? _Pending._
13. **Idempotency-Key** on create (D15)? _Pending._
14. **Soft delete:** `DELETE …/contacts/{id}`, Admin and above (`business.settings`?). Which
    permission exactly? Is there a restore in V1, and who may use it? _Pending._

## 4. Lead status

15. **Route and body.** `PATCH …/contacts/{id}/lead-status` with
    `{ status, customerValue?: { amountMinor, currency } }`, or part of the contact PATCH?
    _Pending._
16. **Customer value.** Required for `customer`, refused for the others? Must the currency be the
    business currency? Can it be 0? Is it kept when the status moves on to `lost`? _Pending._
17. **Permission.** The UI offers the control to `drafts.write` (Owner, Admin, Editor). Correct?
    _Pending._

## 5. Tags and custom fields

18. **Tags on a contact.** `POST …/contacts/{id}/tags { tag }` and `DELETE …/tags/{tag}`, or the
    whole list in the contact PATCH? Case-insensitive? Max length (the UI uses 50)? _Pending._
19. **Custom field definitions (D13).** `GET/POST/DELETE …/contacts/fields`, types `text`,
    `number`, `date`, `single_choice`, max 50 per business. Which permission manages them (the UI
    uses `business.settings`)? What happens to stored values when a definition is deleted? Can a
    definition be renamed or its choices changed? _Pending._
20. **Values.** How are values sent: `customFields: { [fieldId]: value | null }` with a date as
    `YYYY-MM-DD` and a number as a JSON number? Is `null` "clear"? Max text length? _Pending._

## 6. Consent

21. **Shape.** Per channel (`whatsapp`, `email`), the latest record: `status` (`granted` |
    `withdrawn`), `source` (`form` | `import` | `manual` | `ad_lead`), exact `wording`,
    `recordedAt`, `ipAddress`. Does the contact return only the latest per channel or the history?
    _Pending._
22. **Recording by hand.** Is there a route for a team member to record consent or a withdrawal
    (e.g. after a phone call)? The Day 11 screen is **display only** until this is answered.
    _Pending._

## 7. Duplicates

23. **Review list.** `GET …/contacts/duplicates` returning open flags with both contacts (list row
    fields), what matched (`phone`, `email`) and when it was flagged, cursor-paginated? _Pending._
24. **"Not a duplicate".** `POST …/contacts/duplicates/{flagId}/dismiss`? Which permission (the UI
    offers it to `drafts.write`)? Does a dismissed pair stay dismissed if one of them is edited
    again? _Pending._
25. **Count.** A cheap way to get the number of open flags for the list banner (a count field on
    the list response, or the review list's first page)? _Pending._

---

## View-model decisions taken (to confirm)

- Lead status labels: New, Contacted, Customer, Lost; Customer shows its value in the business
  currency (integer minor units, rule 16).
- Consent with no record shows "No consent recorded" and "Messages on {channel} are not sent".
- The list fetches only on "Search" (or Enter), not on every key.
- No merge button anywhere (merging is later; nothing is merged automatically).
