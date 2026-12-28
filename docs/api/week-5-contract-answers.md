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
