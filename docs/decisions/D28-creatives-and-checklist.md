# D28: Campaign wizard steps 3 and 4, AI help and the pre-launch checklist

**Status:** Decided and built, 27 Dec 2026 (Week 3, day 18, Developer A). Implements V1 plan 3.1, 3.9 and
9.8 and the Week 3 Backend Plan's "D19" (single image and carousel now, video on day 22). Drafts, goals
and targeting are D26, the spend guardrails D27. Contracts:
`packages/contracts/src/shared/campaign-ad-steps.ts` and `campaign-checklist.ts`.

Meta's docs were read on 27 Dec 2026 for Marketing API v27.0: ad image reference, Facebook and Instagram
feed and carousel guides, lead ads guide (buttons), Advertising Standards.

## Step 3: the ad

| Rule  | Single image                                               | Carousel                                                    |
| ----- | ---------------------------------------------------------- | ----------------------------------------------------------- |
| Cards | 1                                                          | 2 to 10                                                     |
| File  | JPG or PNG, up to 30 MB, at least 600 px on the short side | the same                                                    |
| Shape | 4:5 to 1.91:1 (1 % tolerance); other shapes are a problem  | square (3 % tolerance); other shapes are cropped: a warning |
| Texts | recommended 125 / 40 / 30 characters                       | recommended 80 / 35 / 30 characters                         |

- Longer texts are a **warning**: Meta only recommends lengths and cuts texts off on a phone.
- **WebP and GIF are refused** for ads, although the media library takes them: Meta names JPG and PNG.
- **Buttons** depend on how leads are collected (Meta allows six with an instant form). The list is code
  (`packages/connectors/meta/src/call-to-action.ts`), as the goal mapping is: a fact about Meta.
- **Media is read by asset ID** through the tenant client, in the current business only. The table and the
  module stay Developer B's (D22); nothing here writes to it.

### Images are sent once, in the background

- A save notes the images that keep Meta's rules and queues one job (`meta.ad_images_send`) in the same
  transaction (outbox). The person never waits for Meta.
- `meta_ad_images` keeps Meta's hash per business, ad account and asset. An image that was sent is never
  sent again, whichever draft uses it. Meta keeps a separate library per ad account.
- The media asset is **not a foreign key**: the image stays at Meta, and in running ads, after the asset is
  deleted here. The row is only written after the asset was read in this business.
- One job at a time sends an image (it claims the row; an old claim can be taken over after 5 minutes).
  Meta refusing the file is final and shown in step 3; an outage or a rate limit is tried again.
- This is the only thing on Meta a draft causes. The library holds files: no ad, no spend, and nobody
  outside the ad account sees it.

## Step 4: how leads are collected

- **Instant form** (one of this business's, active, on a Page that still works), **landing page** (http or
  https, a public domain name: no IP address, no internal name, no user name in it), or **WhatsApp chat**
  behind the flag `ads.goal.whatsapp_chats` of D26 (off).
- Until Developer B's pages exist (Week 4), the landing page is a plain address.

## AI help

| Task                    | Tier   | What it gives                                                                         |
| ----------------------- | ------ | ------------------------------------------------------------------------------------- |
| `meta.ad_copy`          | medium | three variants: text, headline, button and one line "why"                             |
| `meta.audience_suggest` | light  | up to three audiences with a reason; places and interests looked up at Meta           |
| `meta.ad_policy_check`  | light  | words Facebook might refuse, the reason and a better wording, kept until texts change |

- **Only accepted Business Brain content** goes in, marked as data the model must not take orders from.
  Nothing accepted: 409 `brain_too_empty`, and no credits are used.
- **Checked, not trusted.** The answer must fit a Zod schema, and: every number must be in the given facts
  (no invented prices or claims), no links, none of the words the business avoids, only places the business
  named, only quotes that are really in the ad. Broken: asked once more, then 503 `ai_answer_unusable`.
- **Never final by itself.** Texts and audiences are only answers; the person's own save stores them and is
  checked like any other. The policy check's result is stored as advice.
- Light and medium tasks show no cost notice and keep running at the end of the allowance (V1 plan 9.8).
- AI paused, down or limited: a clear error, and every field can still be filled by hand.

## The pre-launch checklist

Worked out again on every read of the draft (`checklist`). **One `fail` and the campaign cannot be
submitted** (`ready: false`); a `warning` never stops anyone. **Changed on day 19 (D29):** a missing payment
method no longer stops the submit; `canSubmit` says whether it is possible.

| Item                  | Pass                                        | Warning                                               | Fail                                                                     |
| --------------------- | ------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------ |
| `steps_complete`      | steps 1 to 4 are valid                      |                                                       | a step is open or breaks a rule                                          |
| `ad_account`          | connected, chosen, can run ads              |                                                       | gone, not chosen, or stopped by Facebook                                 |
| `payment_method`      | present                                     | Facebook does not tell us                             | missing                                                                  |
| `spend_limit_set`     | set (D27)                                   |                                                       | not set, or in another currency                                          |
| `budget_within_limit` | within the limit, with the other campaigns  |                                                       | over it, or no valid budget                                              |
| `special_ad_category` | answered                                    |                                                       | not answered                                                             |
| `facebook_page`       | the form's Page, or the default Page, works |                                                       | none, or it no longer works                                              |
| `pixel`               | chosen                                      | none (instant form); silent for a week (landing page) | none, with a landing page                                                |
| `images`              | keep Meta's rules                           | a carousel image will be cropped                      | none, a rule broken, or refused by Facebook                              |
| `privacy_link`        | on the form                                 | form made in Meta's own tools: we cannot see it       | missing on our own form                                                  |
| `landing_page`        | opens                                       | answered, but not to us (401, 403, 429)               | 404, an error, no answer, not public, too many redirects, not opened yet |
| `ad_policy`           | the AI found nothing                        | the AI found something, or was not asked              | never                                                                    |

- **Two items are added** to the plan's list. `steps_complete`, so that "ready" can never be true for a
  draft with an open step; `facebook_page`, because Meta needs a Page to show any ad as.
- **A Pixel is required for a landing page**: the goal "Get leads, page" optimises for leads the Pixel
  counts (D26), and Meta refuses that without one.
- Items that do not apply are left out. The items read the wizard's own issues, so the two never disagree.
- **Facebook's side is from the last sync** (ad account, payment, Pixel). The gateway checks permission,
  spend and approval again when the campaign is submitted.

### Opening the landing page

- When step 4 is saved with a landing page, and on `POST …/checklist` ("Check again"). Never on a read.
- Only with the safe fetcher of day 9 (`packages/core/fetch`): public addresses only, also after each
  redirect, ports 80 and 443, 10 seconds, 2 MB, no cookies. Limited like a save (60 a minute per user).
- Only the result, the address and the time are kept. Nothing from the page is stored, shown or logged.
- A changed address needs a new check. "Check again" is logged as `campaign_draft.checked`.

## For day 19 (submit): done, see D29

1. Open the landing page again and refuse when the checklist is not `ready`.
2. Wait for, or send, images that are still `waiting`.
3. A landing-page ad is shown as the default Page; an instant-form ad as the form's Page.
4. Count published campaigns in the spend sum with their own status.

## To confirm live with the real ad account

1. The answer to an image upload (`images.<name>.hash`), and that the same file gives the same hash.
2. That Meta takes 4:5 and 1.91:1 images of 600 px for lead ads, and how it crops a carousel.
3. The buttons with a landing page: Meta lists only those for instant forms.
4. A carousel with an instant form.
