# Week 4 contract notes (Developer A → Developer B)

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

### 6. Draft version on submit

Your submit does not send `version` yet (`submit-campaign.tsx` sends only `reason`), so it **stays optional**. Please send
`{ "version": <the draft's version on the review screen>, "reason": … }`. Tell me when it is on main; then I make it required.

### 7. Turning leads on for a Page

With the forwarder on, a Page linked on another Marketing OS server is 409 `page_already_linked_elsewhere`. Nothing else
changes for your screens. The forwarder is off by default.
