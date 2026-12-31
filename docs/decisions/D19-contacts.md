# D19: Contacts, consent, lead status, custom fields, import and export

**Status:** Decided, 18 Dec 2026 (Week 2, day 8; built on days 11–12). Includes the Week 2 Backend
Plan's decision "D13" (custom contact fields). The consent wording for imports and forms: **approved by
Raja, 30 Dec 2026** (below).

**Contract:** `packages/contracts/src/shared/contacts.ts`, `contact-imports.ts`.

## Decision

1. **One contact record per person per business** (V1 plan 9.1). A contact needs a phone or an email.
   Phones are normalised to E.164 (default region from the business country), emails lower-cased;
   invalid values are 400 with the issue on the field.
2. **Duplicates are flagged, never merged**: same normalised phone or email → a duplicate flag for
   review; "not a duplicate" dismisses it for the values that matched. Merge is later.
3. **Lead status** (V1 plan 9.2): new, contacted, customer (value in minor units, business currency,
   0 allowed), lost. The value is kept only while the status is customer; the timeline keeps the
   history. "Leads" in the list and the export is a filter preset: status new or contacted.
4. **Consent per channel** (WhatsApp, email; SMS in V2): granted or withdrawn, with source (form,
   import, manual, ad lead), the exact wording, time and IP when known. No record = no consent.
   Members with `drafts.write` can record consent or a withdrawal by hand, with the wording required.
5. **Custom fields:** text, number, date, single choice; at most 50 active per business; managed by
   Owner and Admin (`business.settings`). Type never changes; choices have IDs (rename safe);
   removing a used choice is refused; a deleted field is archived (values kept, hidden).
6. **Permissions (new keys, Owner and Admin):** `contacts.delete` (soft delete and restore),
   `contacts.export` (CSV export, logged with filters and row count). Import is `drafts.write`
   (Owner, Admin, Editor). Erase ("delete my data") is Owner + recent sign-in, as a job, logged
   without the personal data.
7. **Import:** one call creates the import and returns the signed upload; CSV or XLSX (not XLS), 20 MB,
   50,000 rows, first sheet; preview of 20 rows with a suggested mapping; the user confirms the
   mapping (each field once, phone or email required) and a consent basis per channel (`consented`
   needs a note on how and when; `not_consented` and `unknown` write no record; an import never
   withdraws existing consent). Existing contacts are only filled in, never overwritten. Error report
   (row number and reason only) via a 15-minute signed link. **Day 12: superseded in part by D24**
   (match rule per import, error report with the values, consent never over an existing record).
8. **Export:** CSV in the private bucket, 15-minute signed links, file kept 24 hours, at most
   100,000 rows. Formula cells (`=`, `+`, `-`, `@`, tab, carriage return) get a leading apostrophe,
   except cells that strictly match a plain number (`^\d+(\.\d+)?$`) or `^\+\d{6,15}$` (an E.164
   phone), which cannot hold a formula. Anything else (`+1+cmd`, `-1+2`, `=1`, `@x`) gets it.

## Consent wording: approved by Raja, 30 Dec 2026

In the contract, `packages/contracts/src/shared/consent-wording.ts`. Use it from there; never copy it.

**Contact import** (`IMPORT_CONSENT_QUESTION`, `IMPORT_CONSENT_OPTIONS`, `importConsentStatement`)

- Question: "Have these contacts agreed to receive messages from your business?"
- For each channel: "Yes, they agreed, and I can show proof if asked" or "No / not sure: don't send them marketing messages".
- Saved as proof with every contact: "I confirm these contacts agreed to receive [WhatsApp messages / emails] from [Business name], and
  I can provide proof on request." After it comes what the person wrote about how and when they agreed (item 7).
- "No / not sure" is sent as `unknown`. `not_consented` stays valid in the API; both write no record.

**Forms** (`formConsentText`): one box per channel, never ticked beforehand.

- WhatsApp: "Yes, [Business name] may send me updates and offers on WhatsApp. I can stop anytime by replying STOP."
- Email: "Yes, [Business name] may email me updates and offers. I can unsubscribe anytime."

The person who imports must see the statement before they start, because it is kept as their words. The web app shows the old
options until Developer B switches (`docs/api/week-6-contract-answers.md`, section 11); no real import before that.

## Day 11 implementation (19 Dec 2026)

Built by Developer A on branch `day-11-contacts`. Approved by Nithisha on 19 Dec: the seven tables and
their delete rules, IDs-only activity entries, erase through the gateway, the strict phone check, and
the consent rule for many recipients.

- **Tables** (`a-contacts.prisma`, migration `day11_contacts`):
  - `contacts`, `contact_consents` and `contact_events` use `Restrict` (personal data and proof). Only
    the erase job removes them.
  - `contact_tags`, `contact_tag_links`, `contact_custom_fields` and `contact_duplicates` use
    `Cascade`.
  - Composite foreign keys (D12) everywhere.
  - Consent and timeline rows are append-only: the tenant client and a trigger both refuse UPDATE.
  - CHECKs: phone or email; customer value only while the status is customer; JSON shapes; the
    duplicate pair ordered.
- **Phones:** `libphonenumber-js/max` (full metadata). The default build checks only the length, so a
  number that cannot exist (`52345 67890` in India) would pass. Region: the business country.
- **Search:** `pg_trgm` GIN indexes on name, phone and email, with `business_id` first through
  `btree_gin` (rule 2).
  - The migration creates both extensions `WITH SCHEMA extensions`.
  - The search escapes `\`, `%` and `_`, so they match as text. Prisma's `contains` does not escape
    them.
- **Supabase:** the Supabase docs do not list `pg_trgm` and `btree_gin` by name. Both are trusted
  contrib modules in PostgreSQL 17, so a database owner can create them.
  - **Confirmed 23 Dec 2026:** both are enabled on Supabase staging, in the `extensions` schema.
    For a new environment, check with
    `select name from pg_available_extensions where name in ('pg_trgm','btree_gin');` and enable
    any missing one under Database → Extensions in the `extensions` schema.
- **Activity log:** entries hold IDs, field names, statuses and counts only, never names, phones,
  emails, notes or consent wording. The timeline (`contact_events`) holds the values, and the erase
  removes it.
- **Latest consent** = the record with the latest `recordedAt` (ID breaks a tie), so a back-dated
  import never overrides a newer withdrawal.
- **Consent for many recipients** (gateway `consent.filterEligible(contactIds, channel)`):
  - **Who is allowed:** an active contact with an address for the channel and a latest record of
    `granted`.
  - **Who is excluded, with a reason:** `not_found`, `no_phone`, `no_email`, `no_consent` or
    `withdrawn`.
  - **The action goes on with the allowed contacts only.** The approval payload and the job hold
    only them. The approval details, `approval.requested` and `action.queued` store the counts
    (`recipientsAllowed`, `recipientsExcluded`).
  - **409 `no_eligible_recipients`** only when nobody is allowed (counts per reason, no IDs).
  - **Checked three times:** on request, on approve, and in the job right before sending. If nobody
    is left on approve, the answer is 409 `action_no_longer_allowed` and the approval stays pending.
  - An action declares `recipients: { channel, contactIds, withContactIds }` in `defineAction`.
- **Erase ("delete my data"):**
  - `POST …/contacts/{id}/erase` is Owner + recent sign-in and runs the gateway action
    `contacts.erase` (never approval-class; the AI may never request it).
  - In the same transaction the contact is hidden (`erase_requested_at`, `deleted_at`). It can no
    longer be restored.
  - The `contacts.erase` job (worker, maintenance store) deletes, in one transaction: tag links,
    duplicate flags, consent proof, timeline events, the business's idempotency records whose stored
    response holds any of those IDs, and the contact.
  - **What stays after an erase, and for how long (Week 10):** of a Facebook lead only its two Meta IDs (lead and Page), for
    30 days, so that Meta's repeats and the safety net cannot bring the person back; files that were made before the erase:
    an uploaded import file and its error report (7 days after the import), an export of all contacts (24 hours), a file
    about one person (1 hour). Nothing else: tests read every table for the person's details.
  - It logs `contact.erased` with counts. Activity entries stay; they hold no personal data, so no
    `activity_log` bypass is needed for contacts.
- **Idempotency clean-up:** the worker deletes expired idempotency records (both tables) every hour.
  - It is a worker timer, not a `scheduleTask` row: `scheduled_tasks.business_id` is NOT NULL (rule 2) and this clean-up covers every business and the user routes. This is the same pattern as the
    outbox relay.
  - Only `apps/worker` may import `@marketing-os/db/maintenance` (ESLint and guard test).
- **Tags** are renamed and deleted with `business.settings` (Owner, Admin). Editors set a contact's
  tags (creating new ones) with `drafts.write`.
- **Dashboard:** `contacts` counts active contacts. `newLeadsThisMonth` counts contacts created this
  month. `customersThisMonth` and `revenueThisMonth` cover customers whose `customerSince` is this
  month, valued in the business currency. `hasActivity` and the import step become true with the
  first contact.
- **DB enum:** `consent_channel` already holds `sms` (adding an enum value later is a migration).
  The contract accepts only WhatsApp and email until V2.

## Day 17: one path that finds or creates a contact (27 Dec 2026)

`packages/core/src/contact-match.ts` is the only code that matches a person to a contact. Contact
imports, Meta leads and the public form endpoint (Week 4, Developer B) all use it, so they cannot drift
apart. A test runs the same people through the import and through a lead and compares the result
(`apps/worker/src/jobs/contacts/contact-match.integration.test.ts`).

**The shared rules**

- **Normalisation:** phone to E.164 in the business's country, also when written with its country code
  but no `+` (`919840011111`); email trimmed and lower-cased; text in NFC with single spaces. Adding a
  contact by hand uses the same phone rule.
- **Match** on the phone first, then the email, among active contacts; the oldest contact wins. Only
  empty fields are filled. Nothing is overwritten and contacts are never merged.
- **Duplicates:** when the phone belongs to one contact and the email to another, the phone match is
  used and the pair is flagged for review (new for leads; imports already did this).
- **Consent** is only ever a `granted` record with its exact wording.

**What each caller adds**

|                             | Import (`findOrCreateContacts`)                | Lead or form (`findOrCreateContact`)        |
| --------------------------- | ---------------------------------------------- | ------------------------------------------- |
| Existing contact            | the user's rule: fill, skip or add a duplicate | always fill empty fields                    |
| Lead status of a match      | never changed                                  | Lost becomes New; others stay               |
| Consent on a channel        | only where the contact has no record yet       | always recorded (the person ticked the box) |
| `lead.received`, call alert | never                                          | the caller sends them                       |

**For the public form endpoint** (changed on day 23, D33): call `contacts.fromWebsiteForm(ctx, submission)` from
`@marketing-os/gateway`. It runs `findOrCreateContact` and writes the timeline entry, `lead.received` and the campaign link in one
transaction. Form code never calls `findOrCreateContact` itself and never queries contacts.

**Week 5 (D34):** `findOrCreateContact` needs a touch, and WhatsApp, email and people added by a module come in through
`contacts.fromChannel`. The first and last touch are on the contact.
