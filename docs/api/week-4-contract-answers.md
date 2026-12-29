# Week 4 contract notes (Developer A → Developer B)

## Days 23 to 27: services for your website module

28 Dec 2026, branch `day-23-shared-services`. Decision: D33. What each of your contracts needs before it merges:
`docs/reviews/week-4-dev-b-contracts.md`.

### 1. New values, before anything else

| Where                                                  | New value                                | What to do                                                                              |
| ------------------------------------------------------ | ---------------------------------------- | --------------------------------------------------------------------------------------- |
| `CONTACT_TIMELINE_TYPES`                               | `form.submitted`                         | Show "Sent the form “{formName}”", the answers and the page. Unknown types already show |
| Notification `type`                                    | `leads.none_received`                    | "No leads from <Page> in 24 hours". Its link goes to `/ads/lead-forms`                  |
| Approval `actionType`                                  | `site.publish`, `domain.go_live`         | Title, summary and details are ready to show                                            |
| 409 `details.reason` of your publish and domain routes | `site_not_published`, `domain_not_ready` | Show `message`                                                                          |
| `lead.received`: `data.website`                        | new, optional                            | For a website form: site, form, submission, campaign and ad                             |

### 2. Submit a campaign: `version` is required now

`POST …/campaign-drafts/{draftId}/submit` without `version` is 400 since day 23. Your #80 sends it, so nothing changes for the
screen. Since your #83 (29 Dec 2026) `version` is required in the shared `submitCampaignDraftRequestSchema` too;
`submitCampaignDraftServerSchema` is now the same schema under the name you import. In `campaignDraftSchema` it is still optional
(always sent): `campaign-submit.test.tsx`, "submits nothing without the version of the server", feeds the screen a draft without it.
Please change that test and the `undefined` branch in `submit-campaign.tsx`, and tell me. Then I make it required there too.

### 3. A form becomes a contact

```ts
import { contacts } from '@marketing-os/gateway';

// In your public endpoint, inside a context whose business you found from the host (never from the body):
const result = await contacts.fromWebsiteForm(
  ctx,
  {
    submissionId, // UUID made once per filled form; the same one again returns the first result
    siteId,
    formId,
    formName: 'Book a check-up',
    pagePath: '/offers/check-up', // without "?" and "#"
    fields: [
      { label: 'Your name', value: 'Asha Rao', contactField: 'name' },
      { label: 'Phone', value: '098400 12345', contactField: 'phone' },
      { label: 'Budget', value: '5000', contactField: 'custom_field', customFieldId },
      { label: 'When?', value: 'Monday', contactField: null }, // timeline only
    ],
    // Ticked boxes only, with the wording of the PUBLISHED form. Never the text the browser sent.
    consents: [{ channel: 'whatsapp', wording: form.consents.whatsapp.wording }],
    utm: { source, medium, campaign, content, term }, // the utm_* values as text; null when there are none
    ip: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
  },
  {
    // Same transaction. For every outcome, but not for a repeat. Write only through `tx`: it can run twice.
    inTransaction: async (tx, r) => {
      await tx.formSubmission.create({
        data: { id: submissionId, contactId: r.contactId /* … */ },
      });
      await notifyRoles(
        ['owner', 'admin'],
        {
          type: 'lead.new',
          title:
            r.previousLeadStatus === null ? 'New lead from your website' : 'Someone enquired again',
          body: `A lead came in from "${form.name}".`, // never the person's name or answers
          path: r.contactId === null ? null : `/contacts/${r.contactId}`,
          entity: r.contactId === null ? null : { type: 'contact', id: r.contactId },
          dedupeKey: `lead.new:${submissionId}`,
        },
        tx,
      );
    },
  },
);
```

| `result`             | Meaning                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------- |
| `outcome`            | `created`, `matched`, or `no_contact` (no usable phone or email: nothing written, no `lead.received`) |
| `contactId`          | null only for `no_contact`                                                                            |
| `duplicateFlagged`   | this form raised a possible duplicate, to be reviewed in Contacts                                     |
| `leadId`             | the lead of `lead.received`                                                                           |
| `previousLeadStatus` | an existing contact enquired again; `lost` has become New                                             |
| `campaign`           | `{ campaignId, adId }` of this business's campaign that brought the visitor, or null                  |
| `repeated`           | the same submission again                                                                             |

- **We do:** normalise, match, fill empty fields, flag duplicates, Lost → New, consent proof, timeline, `lead.received`, campaign link, log.
- **You do:** host → business, form lookup, honeypot, fill time, rate limits, checking answers against the form, your own
  submission row, the team's alert. Never answer the visitor with anything from `result`.
- Bad input throws a `ZodError`: it means your code built the input wrongly, not that the visitor did.
- Do not query or write contacts, and do not call `findCampaignSource`: the service does it.
- "Delete my data" removes our lead. Tell me when `form_submissions` exists, so the erase job removes those rows too.

### 4. Publish a site, put a domain live

**Changed on day 29:** an Owner or Admin no longer goes through the inbox but confirms a summary first, and the facts of your
`WebsiteModule` have new fields. Follow section 1 of `week-5-contract-answers.md`; the table and `domainGoLiveFacts` below are replaced by it.

In your routes:

```ts
await gateway.execute({ type: 'site.publish', input: { siteId, draftVersion } }); // the version on the screen
await gateway.execute({ type: 'site.publish', input: { siteId, rollbackToVersionId } }); // roll back
await gateway.execute({ type: 'domain.go_live', input: { domainId } });
// → { outcome: 'queued', jobId } or { outcome: 'pending_approval', approvalId }
```

| Who asks       | First publish | Later publish or rollback | Domain live |
| -------------- | ------------- | ------------------------- | ----------- |
| Owner or Admin | inbox         | at once                   | inbox       |
| Editor, AI     | inbox         | inbox                     | inbox       |

**Show this:** on a first publish or a domain an Owner or Admin also gets `pending_approval`. Send them to `/approvals?approvalId=…`,
where they can approve their own request. Errors: 403 Viewer, 404 not this business's, 409 `draft_changed`, `site_not_published`,
`domain_not_ready`, 503 until your module is connected.

**Connect your module** (I review these lines):

1. `apps/api/src/modules/website/gateway-module.ts`, yours: a `WebsiteModule` from `@marketing-os/gateway`.

   ```ts
   export const websiteModule: WebsiteModule = {
     // null = no such site in this business (404)
     sitePublishFacts: async ({ siteId, rollbackToVersionId }) => ({
       siteName,
       publishedBefore, // true once any version was live
       draftVersion, // goes up with every change of the site
       rollbackToNumber, // the number of that version of this site, else null
     }),
     domainGoLiveFacts: async ({ domainId }) => ({
       domain,
       siteName,
       modeLabel: 'We host the whole website',
       originAddress, // folder mode, else null
       sitePublished,
       notReadyReason: null, // or a sentence: 'Add the DNS record first.'
     }),
     // Optional, in the gateway's transaction:
     onApprovalRequested: async (tx, action, { approvalId }) => {}, // keep approvalId on the site or domain
     onQueued: async (tx, action, jobId, allowed) => {}, // freeze the draft, mark it "publishing"
   };
   ```

2. `apps/api/src/server.ts`: `apiActionRegistry({ …, website: websiteModule })`, and the same in the test harness.
3. `apps/worker/src/jobs/website/`, yours: `defineJob(sitePublishJob, async ({ payload, ctx, jobId }) => { … })` and
   `defineJob(domainGoLiveJob, …)`; one line each in `apps/worker/src/jobs.ts`. Payload: `siteId` with `draftVersion` or
   `rollbackToVersionId`; `domainId`; and `approvalId` when it was approved.

- Connect 2 and 3 in the same pull request: with only step 2 a publish would be queued that nobody handles.
- A job can run twice. Keep `jobId` on `site_versions`, unique per business.
- Whether a request still waits: read the approval's status by the `approvalId` you kept. Do not copy the status.

## Day 22: video ads, link clicks, forwarder

28 Dec 2026, branch `day-22-video-forwarder`. Contracts (source of truth): `packages/contracts/src/shared/`
`campaign-ad-steps.ts`, `campaign-drafts.ts`, `campaign-checklist.ts`, `campaigns.ts`, `meta-dashboard.ts`, `lead-forms.ts`.
The contract is pushed first; the server follows on the same branch.

### 1. New enum values, before anything else

| List                                         | New value                                                                           | Does it break a screen that lists every value?               |
| -------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `AD_FORMATS`                                 | `single_video`                                                                      | No, checked against your code. The format picker needs it    |
| `CHECKLIST_ITEMS`                            | `video`                                                                             | No. It comes instead of `images` for a video ad              |
| `CAMPAIGN_STEP_ISSUE_CODES`                  | `video_missing`, `video_not_ready`, `video_type`, `video_too_large`, `video_failed` | No. Show `message`                                           |
| `CAMPAIGN_PROBLEM_CODES`                     | `video_failed`                                                                      | No. Show the problem's own text                              |
| `AD_VIDEO_STATUSES` (new list)               | `waiting`, `processing`, `ready`, `failed`                                          | New                                                          |
| `AD_VIDEO_CONFLICT_REASONS` (new list)       | `video_not_ready`                                                                   | New: 409, show `message`                                     |
| `AD_VIDEO_REFUSED_CODES` (new list)          | `unknown_thumbnail`                                                                 | New: 400 in `details.issues[].code`, show `message`          |
| `LEAD_FORWARDER_CONFLICT_REASONS` (new list) | `page_already_linked_elsewhere`                                                     | New: 409 when leads are turned on for a Page, show `message` |

**No campaign status and no publish step is added.** A campaign that waits for its video has the status
`waiting_for_images` and the step `images`, as with images. Show `statusText`: it says what it waits for.

New fields on answers you already read (`video`, `allClicks`) are optional in the schema only so that your test data
still parses; the server always sends them.

### 2. Step 3 with a video

`PATCH …/campaign-drafts/{draftId}/steps/ad`:

```json
{
  "format": "single_video",
  "video": { "mediaId": "…", "thumbnail": { "source": "media", "mediaId": "…" } }
}
```

- `video.mediaId`: one MP4 of the media library that is `ready`. `cards` is not used for this format; it is kept, so
  switching back to images loses nothing. Text, headline, description and button work as before.
- The answer has `ad.data.video: { mediaId, videoStatus, reason, durationMs, width, height, thumbnail }`.
- Limits to show before the upload are in `AD_STEP_LIMITS.video`: 1 second to 40 minutes, at least 250 pixels wide, from 9:16
  to 16:9. The media library's own 200 MB stays the limit for the size. `recommended.single_video` has the text lengths.

### 3. `videoStatus`

| Value        | Meaning                                          | Suggested text                     |
| ------------ | ------------------------------------------------ | ---------------------------------- |
| `waiting`    | being sent to Facebook in the background         | "Sending the video to Facebook…"   |
| `processing` | Facebook has it and prepares it                  | "Facebook is preparing the video…" |
| `ready`      | can be used                                      | "Ready"                            |
| `failed`     | cannot be used; `reason` says why, plain English | show `reason`, with "Try again"    |

- Read the draft again every 5 seconds while it is `waiting` or `processing`. A save never waits for it.
- "Try again": send the same `video` again.
- The same video is sent to an ad account only once, also when another draft uses it: it can be `ready` at once.
- Submitting is possible while it is `waiting` or `processing`: the campaign goes on by itself when the video is ready.
  A thumbnail must be chosen by then, and a `failed` video stops the submit.

### 4. The thumbnail

Every video ad needs one still picture. Two ways, in `video.thumbnail`:

- `{ "source": "media", "mediaId": "…" }`: an image of the media library (JPG or PNG). Possible at any time.
- `{ "source": "suggested", "id": "…" }`: one of Facebook's. Load them with
  `GET …/campaign-drafts/{draftId}/video-thumbnails` once the video is `ready` (before that 409 `video_not_ready`):
  `{ data: [{ id, url, width, height, preferred }], nextCursor: null }`. Preselect the `preferred` one, but save it: nothing is
  chosen by itself. The addresses are Facebook's and expire, so show them at once and never store them.

Left out, the thumbnail stays; `null` clears it; choosing another video clears it. None chosen: the step has the issue `required`
at `video.thumbnail`.

### 5. Dashboard: `clicks` now means link clicks (changed meaning)

- `clicks` and `ctr` in `totals`, `previous`, `change`, `byDay` and `campaigns` now count **link clicks**: clicks that lead to
  the form or the landing page. Before, they counted every click. Label them "Link clicks" and "Link CTR".
- `allClicks` (new, in `totals`, `previous`, `campaigns` and `byDay`) has every click, also likes and "see more". Show it
  smaller, or not at all. It has no `change` and no Explain button.
- Days from before this release show their link clicks after the first night: the nightly sync reads them again once.

### 6. Draft version on submit (done: required since day 23, see above)

Your submit does not send `version` yet (`submit-campaign.tsx` sends only `reason`), so it **stays optional**. Please send
`{ "version": <the draft's version on the review screen>, "reason": … }`. Tell me when it is on main; then I make it required.

### 7. Turning leads on for a Page

With the forwarder on, a Page linked on another Marketing OS server is 409 `page_already_linked_elsewhere`. Nothing else
changes for your screens. The forwarder is off by default.
