# Events: what a change records, and who may react to it

A **domain event** tells other modules that something happened. There are two: `lead.received` and `module.metrics_reported` (below). It travels
through the outbox to its consumers (D43). Otherwise a change is recorded in two places, both written
in the same transaction as the change itself:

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

## Domain events (day 16)

Every domain event uses one versioned envelope, `DomainEvent<T>` (`packages/contracts/src/shared/events.ts`),
written with the change in the same transaction and delivered as a job through the outbox (job ID
`event-{id}`, so it is queued once). Payloads hold IDs, flags and counts only (rule 8): a consumer reads
the contact, the consent record or the form through the tenant client of `businessId`.

```jsonc
{
  "id": "0195…",            // UUID v7: deduplicate on it
  "type": "lead.received",
  "version": 1,             // a breaking change to `data` makes version 2
  "businessId": "0194…",
  "occurredAt": "2026-12-26T10:00:03.120Z",
  "source": "meta_lead_ad", // or "website_form" (day 23, D33)
  "entityId": "0195…",      // the lead (meta_leads.id or website_leads.id)
  "data": { … }
}
```

### Consumers (Week 7, D43)

```ts
import { defineEventConsumer } from '@marketing-os/queue';

export const leadScoring = defineEventConsumer<LeadReceivedEvent>({
  name: 'lead_scoring', // stored with every delivery: never rename it
  type: 'lead.received',
  versions: { 1: leadReceivedEventSchema }, // the versions you understand
  handle: async ({ event, ctx, attempt, willRetry, logger }) => { … },
});
```

Add it to `leadConsumers` in `apps/worker/src/jobs.ts`. A new consumer gets the events from then on, not older ones.

| What happens                                       | Result                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| The same event again                               | Ignored: one row per consumer and event ID (`event_deliveries`)                                    |
| A version you do not list                          | `parked`, a warning in the log. Deliver it after the next deployment                               |
| `handle` throws                                    | Again after 5 s, 15 s, 1 min, 5 min, 15 min, 1 h, 3 h; other consumers are not affected            |
| The 8th try fails, or an error that is final (4xx) | `dead`: an error in the log and in Sentry                                                          |
| The process stops during `handle`                  | It runs again for the same event: your work must be safe to repeat (a unique row, a dedupe key, …) |

`pnpm events:failed --business <id>` shows the counts and what was not delivered. `--retry` delivers those again.

### `lead.received` (version 1)

Written **once per new lead** that created or matched a contact: by `contacts.fromWebsiteForm` for a website form (day 23), and
by the Meta lead job (webhook) or the
15-minute safety net, whichever stores the lead first (the unique Meta lead ID per business makes it
once). Not written for a lead with no usable phone or email (`no_contact`), for a repeat of a lead, or
for imported contacts (D24). Job name `lead.received`, queue `default`. Consumers: `lead_reply`, the instant reply, as
soon as a messaging module registers a sender, `lead_alert`, the team's alert and reminder (D44), and `dashboard_leads`, which
updates the dashboard's daily numbers (D45).

| `data` field                                               | Type                                    | Meaning                                                                                                                              |
| ---------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `leadId`                                                   | UUID                                    | Our lead (same as `entityId`).                                                                                                       |
| `contactId`                                                | UUID                                    | The contact it created or matched (one person per business).                                                                         |
| `contactOutcome`                                           | `created` \| `matched`                  | A new contact, or an existing one with the same phone or email.                                                                      |
| `hasPhone`                                                 | boolean                                 | The contact now has a phone (E.164).                                                                                                 |
| `hasEmail`                                                 | boolean                                 | The contact now has an email.                                                                                                        |
| `consentGiven`                                             | `{ whatsapp: boolean, email: boolean }` | Consent this lead gave by ticking the form's box for the channel. False means none from this lead; check the consent record.         |
| `meta`                                                     | object \| null                          | Meta's IDs for `meta_lead_ad`; null for other sources.                                                                               |
| `meta.formId`                                              | UUID \| null                            | Our lead form, when Marketing OS knows it.                                                                                           |
| `meta.metaFormId`                                          | digits                                  | Meta's form ID.                                                                                                                      |
| `meta.metaPageId`                                          | digits                                  | The Facebook Page.                                                                                                                   |
| `meta.metaAdId`, `meta.metaAdsetId`, `meta.metaCampaignId` | digits \| null                          | The ad that brought the lead; null for an organic lead or when Meta did not say.                                                     |
| `meta.isOrganic`                                           | boolean                                 | The form was filled in without an ad.                                                                                                |
| `meta.via`                                                 | `webhook` \| `safety_net`               | How the lead reached us.                                                                                                             |
| `website`                                                  | object, left out                        | Only for `website_form`: `{ siteId, formId, submissionId, campaignId, adId }`; the campaign and ad are this business's own, or null. |

**Rules for consumers:**

- A message to the lead is the instant reply's job (D44). Do not write a second consumer that sends one.
- Only channels with consent: always check
  `consent.filterEligible` (or the latest consent record), never `consentGiven` alone.
- Never read or copy the lead's answers into a message log; read the contact by `contactId`.
- `matched` contacts may already be in a conversation. The instant reply goes to one person at most once in 24 hours (setting).

### `module.metrics_reported` (version 1, Week 8, D46)

The numbers of **one day of one module**, for the main dashboard. Sent by the website, messaging and social modules with
`reportModuleMetrics(tx, …)` from `@marketing-os/gateway`, never by hand. How to send: `docs/api/week-8-contract-answers.md`. The
keys: `docs/metrics.md`. `source` is the module and `entityId` the business.

| `data` field | Type                                 | Meaning                                                              |
| ------------ | ------------------------------------ | -------------------------------------------------------------------- |
| `module`     | `website` \| `messaging` \| `social` | Whose numbers                                                        |
| `date`       | `2027-02-03`                         | A day in the business's timezone                                     |
| `asOf`       | ISO 8601, UTC                        | When they were counted. The newest report of a day wins              |
| `metrics`    | `[{ key, value, currency? }]`        | 1 to 50. `value` is the whole day; `currency` for money only, always |

Consumer: `dashboard_metrics`, which stores them in `business_metrics_daily`. A repeat changes nothing. Numbers only, never names.

### Lead timeline and activity

| Record                                         | Data                                                                                                                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Timeline `ad_lead.received`                    | `{ leadId, metaLeadId, formId, metaFormId, formName, metaCampaignId, metaAdsetId, metaAdId, isOrganic, via, outcome, answers: [{ question, answer }], consentGiven, invalid? }` |
| Timeline `consent.recorded`                    | per channel ticked, with the exact wording (source `ad_lead`)                                                                                                                   |
| Timeline `form.submitted` (day 23)             | `{ leadId, submissionId, siteId, formId, formName, pagePath, outcome, answers, consentGiven, campaignId, adId, utm, invalid?, previousLeadStatus? }`                            |
| Activity `website.lead_received` (day 23)      | `{ submissionId, siteId, formId, contactId, contactOutcome, campaignId, adId, consentWhatsapp, consentEmail }`: IDs and flags only                                              |
| Activity `meta.lead_received`                  | `{ metaLeadId, metaFormId, leadFormId, via, contactOutcome, contactId?, consentWhatsapp, consentEmail }`: IDs and flags only                                                    |
| Activity `meta.lead_form_created`              | `{ metaFormId, pageExternalId, questionTypes, consentChannels }`                                                                                                                |
| Activity `meta.lead_forms_refreshed`           | `{ pageExternalId, found, added }`                                                                                                                                              |
| Activity `meta.lead_webhook_changed`           | `{ pageExternalId, status, failure?, cause }`                                                                                                                                   |
| Notification `lead.new` (Owner, Admin)         | Title "New lead from Facebook", the form's name only; link to the contact (or the lead when it has no contact)                                                                  |
| Notification `lead.call_reminder` (week 7)     | To Owners and Admins, once per lead that is still New after 2 hours (setting)                                                                                                   |
| Timeline `lead.reply_sent` (week 7)            | `{ leadId, channel }`                                                                                                                                                           |
| Activity `contact.lead_reply_sent` (week 7)    | `{ leadId, channel, firstAttemptMs }`                                                                                                                                           |
| Activity `contact.lead_reply_skipped` (week 7) | `{ leadId, reasons: { whatsapp?, email? } }`                                                                                                                                    |
