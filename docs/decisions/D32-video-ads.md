# D32: Video ads

**Status:** Decided and built, 28 Dec 2026 (Week 4, day 22, Developer A). Extends D28 (step 3) and D29 (publishing).
Contracts: `packages/contracts/src/shared/campaign-ad-steps.ts`, `campaign-drafts.ts`, `campaign-checklist.ts`.
Read in Meta's docs on 28 Dec 2026, Marketing API v27.0. Nothing was tried with Meta: there is no app yet.

## What a video ad is

- Format `single_video`: one MP4 of the media library, one still picture, and the same texts, button and form or landing page
  as an image ad. Carousels stay images only.
- **Limits:** 1 second to 40 minutes, at least 250 pixels wide, 9:16 to 16:9. Our media library takes 200 MB, well below
  Meta's own limit. Meta's pages do not all name the same numbers; these are the ones most placements share.
- Length and shape are read from the MP4's own header, a few small pieces of the file. No `ffmpeg` (D22). What cannot be
  read is left to Meta to judge.

## Sending the file

- **Streamed.** The worker reads 4 MB from storage, passes it on, and reads the next piece only when Meta has taken the last
  one. The whole video is never in memory. One worker process sends one video at a time.
- **Memory ceiling:** a test sends 200 MB and fails when the process grows by 128 MB or more, or when more than 5 pieces are
  held. Measured on 28 Dec 2026 with 200 MB from MinIO to a receiver on the same computer: **34 MB** more than before the upload.
- **Resumed.** Meta says how many bytes it has; the next try goes on from there.
- **Once per ad account.** `meta_ad_videos` keeps Meta's ID for a media asset and an ad account (unique). Another draft with the
  same video sends nothing.
- The upload address gets our token in a header, so only `https://rupload.facebook.com` is accepted.

## Waiting for Meta

- Status: `waiting` → `processing` → `ready` or `failed`, with a reason in plain English. Meta is asked every 10 seconds at first,
  every 2 minutes later. After 24 hours it is given up.
- An outage or a rate limit is tried again by itself. A video that Meta refuses is not.
- It runs as a hidden scheduled task (rule 8). It starts when step 3 is saved, so that the video is usually ready before the submit.
- **Submitting does not wait.** A submitted campaign lets go of its publish job; the video wakes it when it is ready. If the video
  fails, the campaign fails with that reason, and nothing was made at Meta. The status is `waiting_for_images`, the one the
  screens know, with a text that names the video: a new status would have broken Dev B's lists.

## The still picture

Needed for every video ad, and always a person's choice: an image of the media library, or one that Meta suggests. Meta's
addresses expire and cannot be used in an ad, so a suggested picture is copied to the ad account's image library when the
campaign is published.

## To check live

1. The upload steps with a system-user token, also whether the upload address accepts it without `appsecret_proof`.
2. The words Meta uses in `status` while it prepares, when it fails and when an upload expired.
3. The suggested thumbnails: are there some at once when the video is ready, and from which host?
4. An ad with a video and an instant form.
5. The limits above, against what Ads Manager accepts.

## Not chosen

- **Giving Meta a link to the file** (`file_url`): a private file would need an address that works for as long as Meta may take.
- **Waiting inside the job:** it would hold a place in the worker for many minutes.
- **Choosing Meta's preferred thumbnail for the person:** the picture is part of the ad, and the person approves the ad.
