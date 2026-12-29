# Contacts, version 1: the one guide

For Developer B and every module that comes later. It replaces the contacts parts of the weekly contract notes; those stay
as history. Contracts: `packages/contracts/src/shared/` (`contacts`, `contact-touches`, `contact-channels`, `contact-rights`,
`contact-imports`, `segments`, `website-leads`, `events`). Decisions: D19, D24, D33, D34, D35, D37.

## 1. What version 1 promises

- **From 29 December 2026 the contacts contract only grows**: new optional fields, new endpoints, new enum values.
- Nothing is removed, renamed, made stricter, or given another meaning. That would be a version 2: new names beside the old
  ones, a note here, and the old ones stay for at least two weeks after your screens have moved.
- `contacts-v1.test.ts` compares every schema with a frozen copy, so a breaking change fails CI.
- **New enum values can still come.** Show an unknown value with a neutral label; never hide the row, never crash. They are
  announced to you before the pull request (CLAUDE.md, "Contract rules").

## 2. Which way in

One person is one contact per business. A module never writes the contact tables; it hands the person over.

| The person comes from              | Call                                              | Sends `lead.received` |
| ---------------------------------- | ------------------------------------------------- | --------------------- |
| A form on the business's website   | `contacts.fromWebsiteForm(ctx, submission, opts)` | yes                   |
| WhatsApp, email, added by a module | `contacts.fromChannel(ctx, person, opts)`         | no                    |
| A Facebook lead form               | built in, nothing to call                         | yes                   |
| A file                             | the import endpoints                              | never                 |
| A teammate, by hand                | `POST /contacts`                                  | no                    |

```ts
import { contacts } from '@marketing-os/gateway';

const result = await contacts.fromChannel(
  getContext(), // the business of this request or job; a businessId in the input is refused
  {
    channel: 'whatsapp', // 'whatsapp' | 'email' | 'manual'
    source: 'whatsapp', // the same; with channel 'manual' it may say where the person wrote
    identifiers: { phone: message.from }, // as received; and/or email
    name: profileName, // fills an empty name, never replaces one
    touch: { ref: conversationId, occurredAt: message.sentAt },
  },
  {
    // Your own rows, in the same transaction. It may run again: write only through `tx`, call no provider here.
    inTransaction: async (tx, { contactId }) => {
      /* … */
    },
  },
);
```

`fromWebsiteForm`: the full example is in `week-4-contract-answers.md`, "A form becomes a contact".

| Result               | Meaning                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------- |
| `outcome`            | `created`, `matched`, or `no_contact` (no usable phone or email: nothing of ours written)   |
| `contactId`          | null only for `no_contact`                                                                  |
| `duplicateFlagged`   | a possible duplicate now waits for review                                                   |
| `previousLeadStatus` | what an existing contact was before; `lost` has become New                                  |
| `repeated`           | the same submission or conversation again: nothing was written, `inTransaction` did not run |
| `leadId`, `campaign` | website form only                                                                           |
| `touchId`            | channel only                                                                                |

## 3. What happens inside (`findOrCreateContact`)

The same for every way in. You cannot turn any of it off, and you don't need to do any of it yourself.

1. **Clean.** Phone to `+919840012345` in the business's country, email trimmed and in small letters, text with single spaces.
   What cannot be read is dropped and named in the timeline (`invalid`).
2. **Match.** Among contacts that are not deleted: phone first, then email.
3. **Fill, never overwrite.** Only empty fields are filled. Two contacts are never merged.
4. **Flag.** Phone of one contact and email of another: the phone wins, and the pair waits in Duplicates.
5. **Status.** New contact: New. Existing: unchanged, but Lost becomes New (`re_enquired`). A customer stays a customer.
6. **Touch.** Where the person came from, once per `ref`. First and last touch are kept on the contact.
7. **Consent.** Only what you pass in `consents`, with the exact words.
8. **Record.** Timeline (with the values) and activity log (IDs only).

`findOrCreateContact` itself is internal to the server packages. Call the two functions above; they add the lead, the event
and the timeline entry that belong to it.

## 4. Consent

- **No record means no.** A phone number, an email address or an inbound message is never consent.
- The latest record per channel decides. A record is proof: it is never changed or deleted; a withdrawal is a new record.
- Pass `consents` only for a box the person ticked or words they clearly said. Use the wording of the published form, not text
  the browser sent.
- **Before every message**, right before sending it:

```ts
import { consent } from '@marketing-os/gateway';
const { allowed, excluded } = await consent.filterEligible(contactIds, 'whatsapp');
```

Reasons in `excluded`: `not_found`, `no_phone`, `no_email`, `no_consent`, `withdrawn`. Send to `allowed`. When it is empty, the
gateway answers 409 `no_eligible_recipients`.

- Someone says "stop": record a withdrawal at once (`POST /contacts/{contactId}/consents`, `status: 'withdrawn'`, with their
  words). From a job, tell me: there is no server function for it yet, and I add one with the WhatsApp inbox.

## 5. Sending to many: segments and snapshots

```ts
import { segments } from '@marketing-os/gateway';

const snapshot = await segments.snapshot(ctx, { segmentId, channel: 'whatsapp' }); // when the user sends or schedules
// action: recipientSnapshot: { snapshotId: (input) => input.snapshotId, channel: () => 'whatsapp' }
for await (const batch of segments.snapshotRecipients(ctx, snapshot.id, { batchSize: 500 })) {
  // batch.contactIds: the approved list minus who withdrew since; may be empty, then go on
}
```

- The snapshot is what was approved. Nobody is ever added to it. Store its ID, not the list.
- `segments.resolve(ctx, segmentId, { channel })`: who is in it now. For a preview, never for an approved send.
- `segments.getSnapshot(ctx, snapshotId)`: the numbers again.
- Endpoints for the builder and all rules: `week-5-contract-answers.md`, section 4.

## 6. Endpoints

Base `/api/v1/businesses/{businessId}/contacts`. "Editors" means Owner, Admin and Editor. Shapes: `docs/api/openapi.json`.

| Call                                                                                        | Who                          |
| ------------------------------------------------------------------------------------------- | ---------------------------- |
| `GET /`, `GET /{id}`, `GET /{id}/timeline`, `GET /{id}/consents`                            | everyone                     |
| `POST /`, `PATCH /{id}`, `PUT /{id}/lead-status`, `POST /{id}/notes`, `POST /{id}/consents` | Editors                      |
| `DELETE /{id}`, `POST /{id}/restore` (30 days)                                              | Owner, Admin                 |
| `POST /{id}/erase` ("delete my data")                                                       | Owner, signed in again       |
| `POST /{id}/export` ("export my data"), `POST /{id}/consents/export` (consent proof)        | Owner, Admin                 |
| `GET /consent-audit`                                                                        | Owner, Admin                 |
| `GET /tags`, `GET /fields`, `GET /duplicates`, `GET /duplicates/count`                      | everyone                     |
| `PATCH` and `DELETE /tags/{id}`; `POST /fields`, `PATCH` and `DELETE /fields/{id}`          | Owner, Admin                 |
| `POST /duplicates/{id}/dismiss`                                                             | Editors                      |
| `/segments…`                                                                                | read everyone, write Editors |
| `/imports…`                                                                                 | read everyone, write Editors |
| `/exports…`                                                                                 | Owner, Admin                 |

## 7. Events

- **`lead.received`, version 1**: one per new lead from a Facebook form (`source: 'meta_lead_ad'`) or a website form
  (`website_form`). Never for an import, a channel contact or a repeat. It carries IDs and flags, no personal data: read the
  contact in the event's business.
- It can arrive twice: remember `event.id`. Check consent before replying.
- To react: replace the handler of `lead.received` in `apps/worker/src/jobs.ts` (one line, I review).
- There is no other event for contacts. The timeline and the activity log are for people to read: don't build automation on
  them. If you need an event, ask.

## 8. Errors

One shape everywhere: `{ error: { code, message, details?, requestId } }`.

| Status and code           | `details.reason`                                                                                                                                                                                  | What to do                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 400 `VALIDATION_ERROR`    | `details.issues[]` with `path` and `code` (`invalid_phone`, `unknown_field`, `invalid_value`, …)                                                                                                  | Show it at the field                                  |
| 403 `FORBIDDEN`           | `role_not_allowed`                                                                                                                                                                                | Hide the button                                       |
| 403 `FORBIDDEN`           | `reauth_required`                                                                                                                                                                                 | Sign in again, then repeat                            |
| 403 `FORBIDDEN`           | `business_deletion_scheduled`                                                                                                                                                                     | Back to the list of businesses                        |
| 404 `NOT_FOUND`           |                                                                                                                                                                                                   | Gone, deleted, or another business's: say "not found" |
| 409 `CONFLICT`            | `custom_field_limit_reached`, `custom_field_name_taken`, `choice_in_use`, `tag_name_taken`, `restore_window_passed`, `duplicate_not_open`, `invalid_state`, `export_expired`, `concurrent_change` | Show `message`                                        |
| 409 `CONFLICT`            | `segment_name_taken`, `segment_limit_reached`, `segment_needs_attention`                                                                                                                          | Show `message`; for the last also `details.issues`    |
| 409 `CONFLICT`            | `no_eligible_recipients`                                                                                                                                                                          | Nobody may be messaged: show the reasons              |
| 429 `RATE_LIMITED`        |                                                                                                                                                                                                   | Wait, then repeat                                     |
| 503 `SERVICE_UNAVAILABLE` |                                                                                                                                                                                                   | Something we need is down: try again later            |

From `fromWebsiteForm` and `fromChannel`: a `ZodError` means the calling code built the input wrongly.

## 9. Values

| List                             | Values                                                                  |
| -------------------------------- | ----------------------------------------------------------------------- |
| Contact `source`                 | `manual`, `import`, `form`, `ad_lead`, `whatsapp`, `email`              |
| `leadStatus`                     | `new`, `contacted`, `customer` (with a value), `lost`                   |
| Consent `channel`                | `whatsapp`, `email` (`sms` later)                                       |
| Consent `status`                 | `granted`, `withdrawn`                                                  |
| Consent `source`                 | `form`, `import`, `manual`, `ad_lead`; `via`: `whatsapp`, `email`       |
| Consent audit `source`           | `form`, `import`, `ad_lead`, `manual`, `whatsapp`, `email`              |
| Touch `source`                   | `meta_lead_ad`, `website_form`, `import`, `whatsapp`, `email`, `manual` |
| Custom field `type`              | `text`, `number`, `date`, `single_choice`                               |
| Duplicate `matchedOn` / `status` | `phone`, `email` / `open`, `dismissed`                                  |
| Left out of a send               | `not_found`, `no_phone`, `no_email`, `no_consent`, `withdrawn`          |
| Timeline types                   | `CONTACT_TIMELINE_TYPES` in `contacts.ts`, with the `data` of each      |

## 10. Never

- Never read or write `contacts`, `contact_consents`, `contact_events`, `contact_touches` or a lead table from a module. If
  something is missing, ask for it.
- Never keep your own copy of a name, phone or email. Keep `contactId` and read it when needed: otherwise "delete my data"
  misses it.
- Never send without `consent.filterEligible` right before. A segment, an old snapshot or "they wrote to us" is not enough.
- Never treat an import as new leads: no welcome message, no instant reply, no notification per person.
- Never put a name, phone, email or message text into a log, a notification, a job payload or an activity entry.
- Never tell a visitor whether they were already a contact.
- Never answer 403 for another business's contact: it is 404.

## 11. When your module stores something about a contact

In the pull request that adds the table, all four (I review):

1. A composite foreign key `(business_id, contact_id)` with `onDelete: Restrict` (D12).
2. "Delete my data" of a contact: tell me the table; I add it to `eraseContact`.
3. "Export my data": add a section to `apps/api/src/services/contact-files.ts`, or ask me to.
4. Deleting a business: the line in `b-tables.ts` (`docs/api/business-deletion.md`).
