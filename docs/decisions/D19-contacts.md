# D19: Contacts, consent, lead status, custom fields, import and export

**Status:** Decided, 18 Dec 2026 (Week 2, day 8; built on days 11–12). Includes the Week 2 Backend
Plan's decision "D13" (custom contact fields). The consent-basis wording for imports is **draft wording
until Raja confirms**.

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
   (row number and reason only) via a 15-minute signed link.
8. **Export:** CSV in the private bucket, 15-minute signed links, file kept 24 hours, at most
   100,000 rows. Formula cells (`=`, `+`, `-`, `@`, tab, carriage return) get a leading apostrophe,
   except cells that strictly match a plain number (`^\d+(\.\d+)?$`) or `^\+\d{6,15}$` (an E.164
   phone), which cannot hold a formula. Anything else (`+1+cmd`, `-1+2`, `=1`, `@x`) gets it.
