# Events: what a change records, and who may react to it

There is no domain-event bus yet. A change is recorded in two places, both written in the same
transaction as the change itself:

- **Contact timeline** (`contact_events`, per contact): what happened to one contact, with the values.
  Removed by "delete my data".
- **Activity log** (`activity_logs`, append-only, rule 18): who did what, with IDs, field names and
  counts only, never personal data.

Work that must happen because of a change is queued through the outbox (`enqueueInTransaction`,
rule 8), never by watching these tables. When a bus or automation engine arrives, it reads the
events below and must keep the rules in this file.

## Contacts

| Event (timeline `type`)                                                       | Data                                                 | Written when                                             |
| ----------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------- |
| `contact.created`                                                             | `{ source, importId? }`                              | A contact is created (by hand, by the API, by an import) |
| `contact.imported`                                                            | `{ importId, fileName, tags, filled? }`              | An import created the contact or filled in empty fields  |
| `contact.updated`, `lead_status.changed`, `consent.recorded`, `note.added`, … | see `CONTACT_TIMELINE_TYPES` in `shared/contacts.ts` |                                                          |

### Rule: an import is never a new lead (D24)

- **Imported contacts must not trigger new-lead behaviour.** Any consumer of `contact.created`
  (lead-reply, welcome message, new-lead notification, lead scoring, ad-lead sync, …) **must ignore
  `source: "import"`.**
- Imports never write `lead.received` and never queue anything per contact.
- New-lead automations start from the lead source itself (an ad lead, a form on a site, WhatsApp),
  not from `contact.created`.

### One activity entry per import

| Activity action              | Metadata                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `contacts.import_created`    | `{ contentType, sizeBytes }`                                                                      |
| `contacts.import_started`    | `{ totalRows, matchRule, mappedFields, consent: { whatsapp, email } }` (bases, never wording)     |
| `contacts.import_completed`  | `{ totalRows, processedRows, created, updated, skipped, duplicates, failed, notes }`              |
| `contacts.import_cancelled`  | the same counts                                                                                   |
| `contacts.import_failed`     | `{ reason }` (+ the counts if it failed while importing)                                          |
| `contacts.export_requested`  | `{ filters }`: tag, source, lead status and dates; search and city only as `hasSearch`, `hasCity` |
| `contacts.export_completed`  | `{ rowCount }`                                                                                    |
| `contacts.export_failed`     | `{ reason }`                                                                                      |
| `contacts.file_link_created` | `{ file: 'error_report' \| 'export' }`                                                            |

The entity is the import or export (`contact_import` / `contact_export` and its ID). None of these
hold a file name, a storage key, a signed URL or anything from the file.
