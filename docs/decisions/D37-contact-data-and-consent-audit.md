# D37: A person's data, consent proof and the consent audit

Status: accepted, 29 Dec 2026 (day 34, Developer A). Sources: V1 plan 9.1, 9.6; D19, D20, D24, D34.
Contract: `packages/contracts/src/shared/contact-rights.ts`.

## Who

Owner and Admin (`contacts.export`). No recent sign-in: it changes nothing, and the export of all contacts asks for none
either. Every file is logged with the contact's ID and who asked, never with personal data.

## "Export my data" of one contact

- One CSV that opens in Excel: Section, Date, What, Details. Contact fields (also archived custom fields), consents with
  their proof, where the person came from, leads, the whole timeline with notes and form answers.
- It is for the person, so it names no team member ("Team member"), no other contact and no internal ID.
- Read in pages, nothing is cut.
- Not in it: the raw copy of a Facebook lead (kept 30 days; its answers are in the timeline) and which segments the
  person was in.
- A new module that stores something about a contact (messages, bookings) adds a section to
  `apps/api/src/services/contact-files.ts` in the pull request that adds the table.

## Consent proof of one contact

- One CSV, one line per record, oldest first: channel, status, time (local and UTC), source, exact wording, IP address, page,
  browser, recorded by, record ID. Empty cells: not recorded.

## Files

- Made in the request (one person is small), in `exports` of files-temp under an ID of its own; the link lasts 15 minutes.
  `contacts.file_cleanup` deletes the file after an hour; the bucket's one-day rule is the backup.
- A deleted contact is 404: restore it first. "Delete my data" does not remove a file made in the hour before, so an Owner
  can still hand it over.

## Consent audit of a business

- People per channel by their **latest** record (granted, withdrawn, none), and how many can be reached: granted and with an
  address. That is the rule of `consent.filterEligible`; a test compares the two.
- Records (not people) by source, and by source and month in the business's timezone. A person who agreed twice counts twice.
- Only contacts that are not deleted.
- The counts are raw SQL in `packages/db/src/consent-audit.ts` (months in a timezone).
