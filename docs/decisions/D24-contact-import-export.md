# D24: Contact import and export (day 12 rules)

**Status:** Decided and built, 23 Dec 2026 (day 12, Developer A). Extends D19 points 7 and 8 and
uses D20 (file storage). Week 2 plan day 12; V1 plan 3.3, 9.1, 9.2; CLAUDE.md rules 2, 3, 8, 10, 18,
20 and the storage rule. Contract: `packages/contracts/src/shared/contact-imports.ts`.

Where this record and D19 differ, this record wins (it is newer and was set by the product owner on
day 12).

## Files

- **CSV and Excel (.xlsx), up to 20 MB and 50,000 data rows.** No `.xls`. The browser uploads
  straight to the files-temp bucket through a signed PUT (D20). The server picks the key:
  `imports/businesses/{businessId}/{importId}/original.csv|xlsx` (files-temp bucket, D20 update of 26 Dec 2026). The user's file name is stored as a
  column for display only, never in a key, never in the activity log.
- **The real type is checked from the first bytes** in the preview job: a ZIP for `.xlsx`, text for
  `.csv`. A PDF renamed `.csv`, or an encrypted (OLE) Excel file, fails with `wrong_type` /
  `password_protected`.
- **CSV reading** (`csv-parse` 7, our own decoding): UTF-8 with or without BOM, UTF-16 LE/BE (with
  BOM, or detected from the zero bytes), and Windows-1252 when the bytes are not valid UTF-8 (Excel
  "Save as CSV" on Windows). Delimiter: comma, semicolon or tab, detected from the first lines;
  Excel's `sep=;` line is honoured. Quoted newlines are kept. Names in any script are kept as typed.
- **Excel reading: `read-excel-file` 9.3, not `exceljs`, not the npm `xlsx` package.**
  - npm `xlsx` (SheetJS) is frozen at 0.18.5 on npm with known advisories (prototype pollution,
    ReDoS); newer builds are only on SheetJS's own CDN.
  - `exceljs` 4.4.0 (its latest, Oct 2023) fails `npm audit`: high GHSA-2756-j7rr-9464 (zip slip in
    `unzipper`) and moderate GHSA-w5hq-g745-h8pq (`uuid`). No release since.
  - `read-excel-file` 9.3.32 (MIT; depends on `fflate`, `saxen`, `unzipper-esm`, `worker-f`): `npm
audit` clean, released regularly, reads values only. Used with `parseNumber: text => text` so we
    convert numbers ourselves.
- **Zip bombs:** before the Excel library sees the file, our own check (`apps/worker/src/jobs/zip-check.ts`,
  shared with the brochure `.docx` reader) reads the ZIP directory: at most 2,000 entries, 150 MB
  per entry and 200 MB in total once uncompressed, no encrypted entries or unknown compression, and
  each entry must inflate to exactly its declared size. Anything else fails with `unreadable`.
- **Formula cells are never evaluated.** The cached value Excel saved is read; a cell with a formula
  and no cached value is empty. On the way out every cell is neutralised (D19 point 8).

## Preview and mapping

- The header row is the first row among the first 10 non-empty rows that looks like a header; the
  preview shows up to 20 data rows after it. Empty headers become "Column C".
- **Suggested mapping, in order:** header rules (English and common Indian words in several scripts:
  name / full name / naam, phone / mobile / whatsapp / contact no, email / e-mail, city / location,
  tags, source, lead status, value), then the values (80% of samples look like emails or phones),
  then the **light AI task `contacts.import_mapping`** for columns still unmapped.
  - The AI sees the header and **at most 5 sample values per column**, never the file. It returns a
    field, a confidence (high, medium, low) and a short reason. Answers naming an unknown field, or a
    field already used, are dropped.
  - The AI is admitted when the upload completes (`ai.admit`). Over allowance, rate-limited or
    failing: the header and value rules alone. The preview never fails because of the AI.
- **Values:** full name, or first + last name joined; phones with or without the country code
  (default region = the business country; a number that fails is retried with `+`); several phones or
  emails in one cell → the first valid, the rest noted in the error report; Excel dates (serial and
  text, day first), numbers stored as text; lead status synonyms (`won`, `closed won`, `paid` →
  Customer, `lost`, `closed`, `junk` → Lost, `follow up`, `called` → Contacted, …).

## Matching existing contacts

Chosen once per import (`matchRule`), never merged:

| Rule                 | What happens to a row whose normalised phone or email matches an existing contact                |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `fill_empty` default | Only empty fields are filled; nothing is overwritten. The import tag and a timeline entry added. |
| `skip`               | Left alone; counted in `skipped` and noted in the error report (`kept_existing`).                |
| `create_duplicate`   | A new contact is created and flagged as a possible duplicate (D19 duplicate flags).              |

A row matching two different contacts (phone of one, email of the other) creates nothing new: it
fills the first and flags the pair. Two contacts are never merged.

## Consent

- Chosen per channel for the whole import: `consented` (with the exact wording, required),
  `not_consented` or `unknown` (no record). Recorded with source `import`. Never read from the file.
- **An import never replaces a consent record that already exists for that contact and channel**
  (granted or withdrawn): consent is written only where the contact has no record for the channel.

## Imported contacts are not new leads

- No `lead.received`, no lead-reply or welcome automation, nothing queued per contact.
- Each new contact gets the timeline event `contact.created` with `{ source: "import", importId }`,
  and `contact.imported` (also for filled-in contacts). Consumers must ignore `source: "import"` for
  lead automations (docs/events/README.md).
- One activity entry per import: `contacts.import_completed` (or `_cancelled`, `_failed`) with the
  counts only.

## Running the import

- Batches of 500 rows through the same rules as the contacts service (Day 11 code moved to
  `packages/core/src/contacts.ts`), each batch in one serializable transaction with retry (120 s
  transaction timeout).
- **Resume-safe:** `processedRows` is saved in the batch's transaction, and the batch write checks it
  (`processedRows` must still equal the batch start), so a retried job continues after the last
  written batch and never writes a row twice.
- **Cancel** while importing stops after the current batch; contacts already imported stay.
- **Every imported contact is tagged** `Import 19 Dec 2026` (the start date in the business timezone).
- 50,000 rows take about 80 s locally (test budget 240 s).

## Error report

- CSV (UTF-8 with BOM) with **Row, Column, Value, Reason** in plain words
  (`CONTACT_IMPORT_ROW_ISSUES`), in the files-temp bucket (`import-reports/businesses/{businessId}/{importId}/errors.csv`), downloaded through a 15-minute signed link.
- **It holds the offending values** (as the product owner asked on day 12). This supersedes D19
  point 7's "row number and reason only". The values never go to the activity log or logs, and the
  file is deleted with the original 7 days after the import ends.

## Export

- Same filters as the contact list (`contactFiltersSchema`). "Leads only" stays the D19 preset
  `LEADS_PRESET` (lead status new or contacted): every contact has a lead status, so "status set"
  would mean everyone.
- CSV, UTF-8 with BOM, CRLF; columns: contact fields, lead status, customer value (formatted, with
  the currency), tags, custom fields (by label), consent per channel (status and date), source,
  created date (business timezone). Formula guard as in D19 point 8.
- Private bucket, 15-minute signed links, file kept 24 hours, at most 100,000 rows.
- `contacts.export` (Owner, Admin). The activity log holds the filter keys (whether there was a
  search, never its text), the row count and IDs.

## Clean-up (scheduled_tasks, rule 8)

| Task                               | When                                    |
| ---------------------------------- | --------------------------------------- |
| `contacts.import_cleanup` (upload) | 1 hour after create, if never completed |
| `contacts.import_cleanup` (files)  | 7 days after the import ends            |
| `contacts.export_cleanup`          | When the export file expires (24 h)     |

Each is a `scheduleTask` row of the business (shown in Module 6), not a cross-business timer.

## Statuses

The contract's statuses stay as Developer B already built them: `uploading`, `reading`,
`preview_ready`, `importing`, `completed`, `failed`, `cancelled`.

## Storage not configured

Without `STORAGE_ENDPOINT` (Developer B's local setup), import create, complete, error-report link,
export create and link answer 503 `SERVICE_UNAVAILABLE` and write nothing.

## Day 17 note (27 Dec 2026)

Matching, filling, creating and duplicate flags moved from the import job to
`packages/core/src/contact-match.ts`, shared with Meta leads and the public forms (D19 "Day 17"). The rules
of this record are unchanged. The import keeps what is its own: tags, the `contact.imported` entry, row
notes, counts and the resume point.
