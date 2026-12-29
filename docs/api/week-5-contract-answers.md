# Week 5 contract notes (Developer A → Developer B)

Branch `week-5-segments-attribution`, 28 Dec 2026.

## 1. Publish and go live: the Owner or Admin confirms (changed)

New 409 `details.reason`: **`confirmation_required`**, from your publish, rollback and domain routes. Decision: D33, D16.

| Who asks       | What happens                                                                 |
| -------------- | ---------------------------------------------------------------------------- |
| Owner or Admin | first 409 `confirmation_required` with the summary; after confirming: queued |
| Editor         | `pending_approval`, as before                                                |
| AI             | `pending_approval`, always                                                   |

In your routes: add the two fields to the request schema and pass them on.

```ts
import { goLiveConfirmationFields } from '@marketing-os/contracts';

const publishRequestSchema = z.strictObject({
  draftVersion: z.int().positive(),
  ...goLiveConfirmationFields,
});

await gateway.execute({
  type: 'site.publish',
  input: { siteId, draftVersion: body.draftVersion },
  confirm: body.confirm,
  summaryVersion: body.summaryVersion,
});
```

On the screen:

1. Send the request as before. On 409 with `details.reason === 'confirmation_required'`, read `details.summary` with `goLiveSummarySchema`:
   `pages` (at most 500 listed, `pageCount` is the full number), `snapshot` (draft or published version), `domains`, `firstPublish`.
2. Show it with a "Go live" button. On the click, send the same request with `confirm: true` and `summaryVersion: summary.version`.
   Use a new `Idempotency-Key`: the body is different.
3. If it is 409 `confirmation_required` again, something changed in between: show the new summary.

Your `WebsiteModule` (not connected yet, so nothing breaks today) gives more facts:

- `sitePublishFacts`: also `pages: { path, title }[]` (of the draft, or of the version to publish again) and `domains` (the site's live
  domains: `{ domain, modeLabel, originAddress }[]`, empty when there is none).
- `domainGoLiveFacts`: also `pages` (of the published version), and `publishedVersion: number | null` instead of `sitePublished`.

## 2. New values and fields, before anything else

| Where                              | New                                                                                                             | What to do                                                   |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 409 `details.reason`               | `confirmation_required`                                                                                         | Section 1                                                    |
| 409 `details.reason`               | `segment_name_taken`, `segment_limit_reached`, `segment_needs_attention`                                        | Show `message`; for the last one also `details.issues`       |
| `CONTACT_TIMELINE_TYPES`           | `channel.received`                                                                                              | "Came in on WhatsApp", "… by email", "… added by hand"       |
| Activity log actions               | `contact.channel_received`, `segment.created`, `segment.updated`, `segment.deleted`, `segment.snapshot_created` | Labels, if you list them                                     |
| Contact: `firstTouch`, `lastTouch` | new, `contactTouchSchema` or null                                                                               | Always sent; optional in the type until your mocks have them |
| Consent record: `via`              | new, optional: `whatsapp` or `email`                                                                            | Given on that channel; `source` is then `manual`             |
| Timeline `data.touch`              | new, on every entry that brought the person in                                                                  | Same shape for every source                                  |

The contracts: `packages/contracts/src/shared/segments.ts`, `contact-touches.ts` and `contact-channels.ts`.

## 3. A person on WhatsApp or by email: `contacts.fromChannel`

For your WhatsApp inbox (Week 6), email (Week 8) and people a module adds by hand. Your code never reads or writes the contact tables.
Decision: D34.

```ts
import { contacts } from '@marketing-os/gateway';

const result = await contacts.fromChannel(
  getContext(), // the business of this request or job; a businessId in the input is refused
  {
    channel: 'whatsapp', // 'whatsapp' | 'email' | 'manual'
    source: 'whatsapp', // the same; with channel 'manual' it may say where the person wrote
    identifiers: { phone: message.from }, // as received, also without '+'; and/or email
    name: profileName, // fills an empty name, never replaces one
    touch: {
      ref: conversationId, // the conversation, not the message
      occurredAt: message.sentAt, // ISO 8601, UTC
      metaAdId: referral?.sourceId, // click-to-WhatsApp ads only
    },
  },
  {
    // Your own rows, in the same transaction. It may run again: write only through `tx`, never call a provider here.
    inTransaction: async (tx, { contactId }) => {
      if (contactId === null) return;
      await tx.whatsappConversation.create({ data: { businessId, contactId /* … */ } });
    },
  },
);
```

`result`: `{ outcome, contactId, touchId, duplicateFlagged, previousLeadStatus, repeated }`

| `outcome`    | Meaning                                                                 |
| ------------ | ----------------------------------------------------------------------- |
| `created`    | A new contact                                                           |
| `matched`    | A contact that was there; with `repeated: true` nothing was written now |
| `no_contact` | No usable phone or email. `contactId` is null and we wrote nothing      |

- **An inbound message is not consent to marketing.** Leave `consents` out. Pass it only when the person clearly agreed, with the exact words:
  `consents: [{ channel: 'whatsapp', wording: 'Yes, send me offers' }]`.
- Call it when a conversation starts. Later messages of the same conversation do not need it; calling it again is harmless.
- It does not send `lead.received`, so no instant reply starts.

## 4. Segments: endpoints

Base: `/api/v1/businesses/{businessId}/contacts/segments`. Schemas: `packages/contracts/src/shared/segments.ts`.

| Call                        | Body or query                                                | Answer                 | Who                  |
| --------------------------- | ------------------------------------------------------------ | ---------------------- | -------------------- |
| `GET /`                     | `cursor`, `limit`                                            | `segmentListSchema`    | everyone             |
| `POST /`                    | `createSegmentRequestSchema`; `Idempotency-Key`              | 201 `segmentSchema`    | Owner, Admin, Editor |
| `POST /preview`             | `previewSegmentRequestSchema` (rules that are not saved)     | `segmentPreviewSchema` | everyone             |
| `GET /{segmentId}`          |                                                              | `segmentSchema`        | everyone             |
| `PATCH /{segmentId}`        | `updateSegmentRequestSchema`; `rules` replaces all rules     | `segmentSchema`        | Owner, Admin, Editor |
| `DELETE /{segmentId}`       |                                                              | 204                    | Owner, Admin, Editor |
| `GET /{segmentId}/count`    | `channel`: also how many can be messaged on it (`reachable`) | `segmentCountSchema`   | everyone             |
| `GET /{segmentId}/contacts` | `cursor`, `limit`                                            | `contactListSchema`    | everyone             |

```json
{
  "name": "Chennai leads from Meta",
  "rules": {
    "match": "all",
    "items": [
      { "field": "city", "op": "is", "values": ["Chennai"] },
      {
        "match": "any",
        "items": [
          { "field": "touch_source", "touch": "last", "op": "is", "values": ["meta_lead_ad"] },
          { "field": "tag", "op": "any", "tagIds": ["0198f0c2-7a51-7c3e-9d1b-5e2f8a6b4c10"] }
        ]
      }
    ]
  }
}
```

- In the builder, call `preview` after a change (debounced). Counts are kept for 30 seconds; `countedAt` says from when.
- `issues` not empty: show "needs attention" on the segment. Its count, contacts and every broadcast answer 409 `segment_needs_attention`.
- **Ready segments:** every business has four, with `presetKey` `new_leads_waiting`, `recent_customers`, `meta_leads_this_month` or `inactive_60_days`.
  Users can rename, change and delete them.

## 5. Sending to a segment (broadcasts and email campaigns, server side)

Never query contacts for a send. Decision: D35.

```ts
import { defineAction, segments } from '@marketing-os/gateway';

// 1. When the user sends or schedules: freeze the list. This number is on the approval.
const snapshot = await segments.snapshot(getContext(), { segmentId, channel: 'whatsapp' });
// { id, segmentId, segmentName, channel, matched, recipients, excluded: { no_consent: 12 }, createdAt }

// 2. The action names the snapshot. The gateway shows its count on the approval, counts it for the Autopilot
//    limits, and answers 409 `no_eligible_recipients` when nobody on it may be messaged.
defineAction({
  type: 'broadcast.send',
  // … permission, approval rule, input, job as for every action
  recipientSnapshot: { snapshotId: (input) => input.snapshotId, channel: () => 'whatsapp' },
});

// 3. In the job: the approved list, minus who withdrew consent since. Nobody is ever added.
for await (const { contactIds, excluded } of segments.snapshotRecipients(getContext(), snapshotId, {
  batchSize: 500,
})) {
  // contactIds may be empty: go on with the next batch
}
```

- `segments.resolve(ctx, segmentId, { channel })` gives the people who are in it now, in the same batches. Use it for a cost preview, not for a send that
  was approved.
- `segments.getSnapshot(ctx, snapshotId)` gives the numbers again.
- In a long job, check consent again right before each message, as for every send: `consent.filterEligible(contactIds, channel)`.
- Store `snapshotId` on your broadcast. Do not copy the list.

# Part 2 (days 33 to 35)

Branch `week-5-part-2-data-rights`, 29 Dec 2026. Everything is additive; no screen breaks today.

## 6. Contacts are version 1

`docs/api/contacts-v1.md` is now the one guide for contacts: ways in, consent, segments, events, errors, values, and what never to do.
From now on the contract only grows; CI checks it.

## 7. New values

| Where                                    | New                                                                                                                                            | What to do                                               |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| 403 `details.reason`, any business route | `business_deletion_scheduled` (with `dueAt`)                                                                                                   | Go to the list of businesses; Owners see "being deleted" |
| 409 `details.reason`                     | `deletion_already_scheduled`, `deletion_not_scheduled`, `deletion_started`                                                                     | Show `message`                                           |
| `GET /me`, each business                 | `deletion: { dueAt }`, optional; there only while it is being deleted, and only Owners see such a business                                     | "Will be deleted on …", with "Keep this business"        |
| Activity log actions                     | `business.deletion_scheduled`, `business.deletion_cancelled`, `business.deletion_stopped`, `contact.data_exported`, `contact.consent_exported` | Labels, if you list them                                 |

## 8. New endpoints

Base `/api/v1/businesses/{businessId}`.

| Call                                         | Answer                                                   | Who                   |
| -------------------------------------------- | -------------------------------------------------------- | --------------------- |
| `GET /deletion`                              | `businessDeletionSchema`: `status`, `dueAt`, `graceDays` | everyone              |
| `POST /deletion` (Idempotency-Key, no body)  | 202, the same                                            | Owner, recent sign-in |
| `POST /deletion/cancel` (no body)            | the same                                                 | Owner, recent sign-in |
| `GET /contacts/consent-audit`                | `consentAuditSchema`: per channel, by source, by month   | Owner, Admin          |
| `POST /contacts/{contactId}/export`          | `signedDownloadSchema`: "export my data" as CSV          | Owner, Admin          |
| `POST /contacts/{contactId}/consents/export` | `signedDownloadSchema`: the consent proof as CSV         | Owner, Admin          |

- The two files are ready at once. Open `url` straight away; it works 15 minutes. For a new one, call again.
- Delete business: show `graceDays` and what happens first (locked now, ads paused, Facebook disconnected). Ask for the name of the business.
  After a cancel, say that the ads are still paused and Facebook must be connected again.

## 9. Your modules and the deletion of a business

`docs/api/business-deletion.md`. In short:

- **Every new table of yours: one line in `packages/db/src/business-data/b-tables.ts`** and one in the table of D25. CI tells you when it is missing.
- Website and domains: write a `BusinessEraser` that takes the site offline. WhatsApp: one that gives up the number.
- Public pages, forms and webhooks must answer 404 while `business.deletionDueAt` is set.
