# Contract request: contact import and export (Week 2, day 12)

From: Developer B (web) · To: Developer A (contracts and API) · Status: **open**, 17 Dec 2026

The Week 2 Backend Plan (day 12) gives Developer A the contact import (CSV or Excel, preview,
mapping, consent basis, batches, error report) and the CSV export (signed link, Admin and above,
formula cells neutralised). Developer B builds the screens.

On `main` (f4505fe) there is no import, export, R2 or signed-link contract in
`packages/contracts/src/shared/`, no matching route in `apps/api`, and no R2 helper or bucket
configuration. The contacts contract itself (`contacts.md`) is still open; import and export depend
on its field list and consent model.

Until these land, the web app has **callback-driven components only**
(`apps/web/src/components/contacts/import-wizard.tsx`, `import-model.ts`, `contact-export.tsx`):
no endpoint function, no MSW handler, no route. Props are UI types; one adapter will map the
official shapes to them.

**Nothing below is a committed API shape.** Names come from the Week 2 Backend Plan (day 12) and
are **pending Dev A confirmation**. The R2 questions shared with the media library are in
`r2-storage-conventions.md`.

---

## Import: upload and preview

1. **Upload flow.** The plan says "signed upload of CSV or Excel → POST
   `/businesses/{id}/contacts/imports`". Is it (a) `POST …/contacts/imports/uploads` returning a
   signed link, the browser uploading to `files-private`, then `POST …/contacts/imports` with the
   upload ID, or (b) one call that creates the import and returns the link? The UI reports byte
   progress for the R2 upload only and needs to know which call starts the preview job.
2. **Accepted types and limits.** CSV and Excel up to 20 MB and 50,000 rows. Which Excel formats:
   `.xlsx` only, or `.xls` too? Which MIME types does the signing call accept? Is the 50,000-row
   limit checked during the preview job, and with which error code and message? The UI checks size
   and extension before upload and shows the server's message for the rest.
3. **Preview state.** While the job reads the file the UI shows "Reading {file}…" with no
   percentage. How does it learn the preview is ready: `GET …/contacts/imports/{importId}` polling
   (interval?), or an event? Which states (shared `JobState`?) and failure reasons (empty file, no
   header row, wrong encoding, too many rows, password-protected workbook)?
4. **Preview shape.** The UI needs: `fileName`, `columns` (`index`, `header`), `rows` (up to 20, the
   cell text as strings, same order as `columns`), `totalRows`, and `suggestedMapping`
   (column index → field ID or `null`). Is that the shape? Are empty headers given a placeholder
   (for example "Column C")? Which sheet is read from a workbook with several sheets?
5. **Importable fields.** The column menu needs the list of fields with `id`, `label` and whether the
   field identifies a contact (phone, email). Does it come in the preview response or from a fixed
   list in the contacts contract? Are custom fields (D13) included, and how are their IDs written?
   Can tags be imported (one column, comma-separated)?
6. **Rules the server enforces.** The UI blocks: the same field chosen for two columns, and no phone
   or email column. Does the server enforce the same rules with `VALIDATION_ERROR` and `details`
   naming the column? Any other rule (for example a name column required)?

## Import: consent basis and start

7. **Channels.** One consent answer per channel. Which channels: WhatsApp and Email only, or SMS
   too? The demo uses WhatsApp and Email.
8. **Consent basis options.** The UI shows one radio group per channel, nothing preselected, with a
   label and a short description per option, and marks options that mean "cannot be messaged".
   Which options exist (IDs and wording), and which of them mean no consent? This is product
   wording: Raja to confirm.
9. **Start call.** The UI sends the confirmed mapping and the consent basis per channel. Route and
   body? Is it `idempotent: true` (D15), so a double click or a retry does not import twice?
10. **Roles.** The UI lets Owner, Admin and Editor import (`drafts.write`) and tells a Viewer to ask
    one of them. Is that the permission, or is import Admin and above like export?

## Import: progress and report

11. **Progress.** Batches of 500. The UI shows the job state and, only when the server sends it,
    "{n} rows done so far". No percentage, no time estimate. Is `processedRows` available while
    running?
12. **Report shape.** The finished screen shows: rows in the file, new contacts, existing contacts
    updated, possible duplicates to review, rows not imported. Are those the counts (`totalRows`,
    `created`, `updated`, `duplicates`, `failed`)? Does an existing contact matched by phone or email
    get updated, skipped or flagged as a duplicate?
13. **Error report.** Rows not imported go to an error report (row number and reason) in
    `files-private`. Which call returns its signed link, how long is it valid, and is it CSV? The UI
    shows "Download error report" only when `failed > 0`.
14. **Consent records.** Consent is recorded with source `import`. When the user chose a
    no-consent option, is a `not_given` record written, or nothing at all?
15. **Activity log.** Is the import logged once (who, file name, counts), or once per contact?

## Export

16. **Kinds and filters.** The plan says "the filtered contacts or leads". The dialog offers
    Contacts or Leads and sends the list's current filters. Is the body the same filter object as the
    contacts list query? What makes a contact a lead (lead status not `none`?)
17. **Columns.** Which columns are in the file (custom fields? consent per channel? tags?), and in
    which order? Header names in English?
18. **State and link.** The UI shows "Preparing your file…" (no percentage), then a download link
    with "The link works until {time}" and, after that time, "The download link has expired". Does
    the job result give `url`, `expiresAt` and `fileName`? Is 15 minutes the exact validity?
19. **New link.** After expiry, does the user start a new export, or can the same file be signed
    again (`POST …/exports/{id}/link`)?
20. **Roles and log.** Admin and above (`business.settings`?), logged with the kind, filters and row
    count. The UI hides the button below Admin; the API must refuse it (403) as well.
21. **Formula cells.** Cells starting with `=`, `+`, `-` or `@` get a leading apostrophe. Does this
    also cover tab and carriage return (OWASP CSV injection list), and phone numbers like
    `+91 98400 11111`, which would then show the apostrophe in other tools?
22. **Size.** Is there a row limit for one export? What happens at 50,000+ contacts?

## Errors and retries

23. Which error codes can each call return? The UI shows the server message for
    `VALIDATION_ERROR`, a retry for `SERVICE_UNAVAILABLE`, and "Start over" after a failed job.
24. Can an import be cancelled while it runs? The UI has no cancel button for now.
