# Week 3 contract notes (Developer A → Developer B)

## Day 15: scheduled-task registry API and ad account sync

26 Dec 2026, branch `day-15-registry-ad-accounts`. The contracts are the source of truth:
`packages/contracts/src/shared/scheduled-tasks.ts` (route list and rules in its header) and
`shared/connections.ts`. Decisions: D16 (gateway, item 11), D23 ("Day 15 results").

Every contract change is **additive and optional**, so existing mocks still parse. Fields to add to
your mocks when you use them: `system`, `pendingChange` and `includeSystem` (tasks);
`leadWebhookStatus` (Pages).

### 1. Scheduled tasks (Module 6; your Week 5 scheduling)

Routes, under `/api/v1/businesses/{businessId}/scheduled-tasks`:

| Route                       | Who                  | Answer                       |
| --------------------------- | -------------------- | ---------------------------- |
| `GET /`                     | any member           | `{ data, nextCursor }`       |
| `GET /{taskId}`             | any member           | the task                     |
| `POST /{taskId}/pause`      | Owner, Admin, Editor | 200 task                     |
| `POST /{taskId}/resume`     | Owner, Admin, Editor | 200 task, or 202 (see below) |
| `POST /{taskId}/reschedule` | Owner, Admin, Editor | 200 task, or 202             |
| `POST /{taskId}/cancel`     | Owner, Admin, Editor | 200 task                     |
| `POST /{taskId}/run-now`    | Owner, Admin, Editor | 200 task, or 202             |
| `POST /{taskId}/retry`      | Owner, Admin, Editor | 200 task, or 202             |

- **List.**
  - Filters: `module`, `status`, `createdBy` (`user` | `ai` | `system`), and `from` / `to` (UTC ISO
    without an offset, `[from, to)`, on the next run, or on the last run for finished tasks).
  - Paging: `cursor` and `limit` (default 20, max 100).
  - Order: soonest next run first; tasks with no next run come last, newest first.
  - System tasks (for example the daily Facebook check) are left out unless `includeSystem=true`.
    They have `system: true`; they can be viewed but not changed (409 `system_task`).
- **Bodies.**
  - Reschedule: `{ runAt, pattern? }`. `runAt` is a UTC ISO time in the future. `pattern` is only for
    a repeating task.
  - The other POSTs take no body (`{}` is fine; any field is 400).
  - Every POST accepts `Idempotency-Key`.
- **Allowed changes by status** (else 409 `invalid_state`, with `details.status` = the current
  status):

  | Change     | Allowed from              |
  | ---------- | ------------------------- |
  | pause      | scheduled                 |
  | resume     | paused                    |
  | reschedule | scheduled, paused         |
  | cancel     | scheduled, paused, failed |
  | run now    | scheduled, paused         |
  | retry      | failed                    |

  Cancelled and done are final.

- **Tasks that need approval** (`approval` is set, for example a post approved in the Approvals
  inbox, then scheduled):
  - For an Editor (or the AI outside its Autopilot limits), reschedule, run now and retry do not
    change the task yet. The answer is **202** with the unchanged task and
    `pendingChange: { approvalId, change, runAt }`. Show it as "Waiting for approval". The request
    appears in the Approvals inbox with `actionType: 'scheduled_task.change'` and the title
    "Move: …", "Run now: …" or "Run again: …". Approving it applies the change.
  - For an Owner or Admin, the change is self-approved: 200.
  - While the task's own approval or a change is pending, reschedule, run now and retry answer 409
    `approval_pending`.
  - Pause and cancel never need approval.
  - Resume keeps the approved time. If that time passed while the task was paused, resume is a run
    now, with the same rules.
- **Double clicks are safe.** A second run now answers 200 with the same task and adds no new run;
  the task runs once. The other changes answer 409 `invalid_state` on the second click.
- **Errors (400).** `runAt` in the past is 400 on `runAt` (`not_in_future`); `pattern` on a one-off
  task is 400 on `pattern` (`not_repeating`).
- **Times.** All times are UTC. `timezone` is the business's timezone at the last schedule or
  reschedule: show the run time in it.
- **Activity actions** (entity `scheduled_task`): `scheduled_task.paused`, `.resumed`,
  `.rescheduled` (metadata `runAt` and `previousRunAt`), `.cancelled`, `.run_now`, `.retried`. When a
  change went through approval, its entry carries `approvalId` or `selfApproved`.
- **Server-side scheduling** (whoever writes the module's job): use
  `scheduleTask(tx, job, payload, { runAt, module, title, approvalId? })` from
  `@marketing-os/queue`. Pass `approvalId` when the work was approved, so the registry keeps its
  approval rules. Every job queued this way names its task (`scheduledTaskId`), and the worker runs
  only the task's current job. After pause, reschedule or run now, an old job does nothing.

### 2. Ad accounts and Pages (blocker 7)

- **The daily check now runs the same sync as "Refresh accounts".** It updates status, spend cap,
  amount spent, Pixel health, linked Pages, `canRunAds` / `cannotRunReason` / `metaReasonText` /
  `nextStep` and `lastCheckedAt`. The fields are the day 13 ones; nothing new on the ad account.
  `syncing` is true only for a Refresh, not for the daily check.
- **Defaults.** A default ad account or Page that can no longer be used is cleared by a Refresh or
  the daily check. The activity entry is `meta.defaults_changed` (cause `no_longer_usable`), and
  Owners get the notification `meta.default_cleared`.
- **Ad account status.** When an ad account's "can run ads" changes, it is logged as
  `meta.ad_account_status_changed` (entity `connected_asset`; metadata `externalId`, `canRunAds`,
  `cannotRunReason`, `from`). When a selected account can no longer run ads, Owners get one
  notification, `meta.ad_account_cannot_run` (entity `connected_asset`, link
  `/settings/connections`). It is sent only on the change, never repeated daily.
- **New on Page assets (optional):** `leadWebhookStatus`: `not_subscribed` | `subscribed` |
  `failed`. It stays `not_subscribed` until day 16 subscribes the lead webhook.
- **New notification types** (in `NOTIFICATION_TYPES`): `meta.ad_account_cannot_run` and
  `meta.default_cleared`.
- **Rate limits.** Meta's limits are now handled per ad account, so one busy ad account does not
  slow the others. When Meta's limit is reached, a Refresh is retried later by the worker. A call made
  directly by the API answers 503 `SERVICE_UNAVAILABLE` (reason `meta_rate_limited`) with
  `Retry-After`.
- **Blocker 7 status:** all three parts are done once this PR merges, so it can be closed:
  1. the daily re-check (this PR);
  2. one request line per ad account (this PR; a free Redis limiter, D23);
  3. `connect_facebook` reported as done once connected (already since day 14).

## Day 16: lead forms, leads inbox, lead webhook

26 Dec 2026, branch `day-16-lead-forms-webhook`. Contracts (source of truth):
`packages/contracts/src/shared/lead-forms.ts` (routes and rules in its header), `shared/events.ts`
(`lead.received`), `shared/connections.ts` (Page lead status). Decisions: D23 ("Day 16 results").
Everything is **additive**; new fields on existing responses are optional.

### 1. Lead form builder (your screen)

Routes, under `/api/v1/businesses/{businessId}`:

| Route                      | Who                  | Answer                                   |
| -------------------------- | -------------------- | ---------------------------------------- |
| `GET /lead-forms`          | any member           | `{ data, nextCursor }`, newest first     |
| `POST /lead-forms`         | Owner, Admin, Editor | 201 the form (accepts `Idempotency-Key`) |
| `GET /lead-forms/{formId}` | any member           | the form                                 |
| `POST /lead-forms/refresh` | Owner, Admin, Editor | 200 `{ data }`: the forms on that Page   |

- **Create body** (`createLeadFormRequestSchema`):
  - `pageId`: our asset ID of a **selected** Page (from `GET /connections/meta/assets`).
  - `name` (1–200), `locale` (default `en_US`; list `LEAD_FORM_LOCALES`).
  - `questions` (1–15): standard `{ type: 'full_name' | 'phone' | 'email' | 'city' }` (each once),
    or custom `{ type: 'custom', label, options?: string[] (2–10), customFieldId? }`. At least a phone
    or an email question is required. A custom question with `customFieldId` (an active **text**
    custom field) fills that field; otherwise its answer goes to the contact's timeline.
  - `consent` (optional): `{ intro?, whatsapp?: { text }, email?: { text } }`, at least one channel.
    Show the exact text the person will see; it is stored as the consent wording. Boxes are never
    required and never pre-ticked.
  - `privacyPolicy`: `{ url (https), linkText? }`. Optional since day 17: the link in the Business Brain
    is used when it is left out (see "Day 17", point 5).
  - `thankYou`: `{ title, body?, button: 'none' | 'view_website' | 'call_business', buttonText?,
websiteUrl? (https, needed for view_website), phone? (E.164, needed for call_business) }`.
- **Errors:** 400 `VALIDATION_ERROR` (issues with paths; `unknown_asset` on `pageId`,
  `unknown_custom_field` on `questions.N.customFieldId`, `meta_rejected_form` when Facebook refuses
  the form); 409 `page_not_selected`, `page_token_missing` (Refresh the accounts), `connection_not_active`,
  `meta_permission_missing`; 503 `meta_not_configured`, `meta_unavailable`, `meta_rate_limited`.
- **The form** (`leadFormSchema`): `id`, `metaFormId`, `page { assetId, externalId, name }`, `name`,
  `status` (`active` | `archived` | `draft` | `deleted` | `unknown`), `origin` (`marketing_os` |
  `meta`), `locale`, `questions [{ key, type, label, options, contactField, customFieldId }]`,
  `consent`, `privacyPolicy`, `thankYou`, `leadsCount`, `lastLeadAt`, `createdBy`, timestamps.
- **Refresh** (`{ pageId }`) adds the forms already on the Page (made in Ads Manager) with
  `origin: 'meta'`. Those have `consent: null` and **never record consent**: say so in the UI.

### 2. Leads inbox (your screen)

| Route                 | Who        | Answer                               |
| --------------------- | ---------- | ------------------------------------ |
| `GET /leads`          | any member | `{ data, nextCursor }`, newest first |
| `GET /leads/{leadId}` | any member | the lead                             |

- **Filters:** `formId` (our form), `metaCampaignId`, `contactOutcome` (`created` | `matched` |
  `no_contact`), `from` / `to` (received, UTC ISO without offset, `[from, to)`); `cursor`, `limit`
  (default 20, max 100).
- **A lead** (`leadSchema`): `id`, `metaLeadId`, `submittedAt`, `receivedAt`, `via` (`webhook` |
  `safety_net`), `contactOutcome`, `contact { id, name, phone, email } | null`, `form { id, metaFormId,
name }`, `pageExternalId`, `source { metaCampaignId, metaAdsetId, metaAdId, isOrganic }` (Meta IDs;
  campaign names come later), `consentGiven { whatsapp, email }`, `answers [{ question, answer }] | null`
  and `answersKeptUntil`. **Answers are kept 30 days** (plan D18), then `answers` and
  `answersKeptUntil` are null; the contact and its timeline keep them.
- Standard questions appear as `full_name`, `phone`, `email`, `city` in `answers[].question`; show
  your own labels for them.
- `no_contact`: the lead had no usable phone or email. It is still listed; link to the lead, not a
  contact.
- **Notification** `lead.new` (Owners and Admins): link `/b/{businessId}/contacts/{contactId}`, or
  `/b/{businessId}/leads?leadId={leadId}` for a `no_contact` lead (please add that route to the
  inbox). Title and body have no personal data.
- **Contact:** source `ad_lead`; timeline type `ad_lead.received` (data documented in
  `CONTACT_TIMELINE_TYPES`), consent records with source `ad_lead`.

### 3. Turning a Page's leads on (Connected Accounts)

| Route                                                        | Who          | Answer       |
| ------------------------------------------------------------ | ------------ | ------------ |
| `POST /connections/meta/pages/{assetId}/lead-webhook` (`{}`) | Owner, Admin | 200 the Page |
| `DELETE /connections/meta/pages/{assetId}/lead-webhook`      | Owner, Admin | 200 the Page |

- On Page assets: `leadWebhookStatus` (`not_subscribed` | `subscribed` | `failed`) and, new,
  `leadWebhookFailure` (`page_token_missing` | `permission_missing` | `meta_error`, only when
  `failed`). Show "Leads on" / "Leads off" / "Couldn't turn on leads: …" with a retry button.
- **409 `page_already_linked`:** another business in Marketing OS already receives this Page's
  leads. Plain message from the API; one Page sends leads to one business only.
- 409 `page_not_selected`: the Owner must select the Page first.
- Deselecting the Page, disconnecting Facebook or Meta removing access turns leads off on its own.

### 4. `lead.received` (your WhatsApp instant reply)

Payload and rules: `docs/events/README.md` ("Domain events"). In short: a job `lead.received` with
`{ businessId, correlationId, event }`; `event` is the envelope `{ id, type: 'lead.received',
version: 1, businessId, occurredAt, source: 'meta_lead_ad', entityId: leadId, data: { leadId,
contactId, contactOutcome, hasPhone, hasEmail, consentGiven, meta } }`. Written once per lead,
never for imports. Deduplicate on `event.id`; always check consent through the gateway before
sending. Today a no-op handler logs it (`packages/gateway/src/meta/lead-handlers.ts`); replace it
with yours (one line in `apps/worker/src/jobs.ts`).

## Day 17: campaign wizard steps 1 and 2, privacy link, returning leads, one contact path

27 Dec 2026, branch `day-17-campaign-drafts`. Contracts (source of truth):
`packages/contracts/src/shared/campaign-drafts.ts` (routes and rules in its header). Decisions: D26 (goals,
drafts, targeting), D27 (spend guardrails), D19 "Day 17" (contacts), D23 "Day 17 changes". Everything is
**additive**.

### 1. Wizard drafts (your screens)

Under `/api/v1/businesses/{businessId}`. "Editors" means Owner, Admin and Editor.

| Route                                             | Who        | Answer                                         |
| ------------------------------------------------- | ---------- | ---------------------------------------------- |
| `GET /campaign-drafts`                            | any member | `{ data, nextCursor }`, newest first; `status` |
| `POST /campaign-drafts` `{ adAccountId?, name? }` | Editors    | 201 the draft (accepts `Idempotency-Key`)      |
| `GET /campaign-drafts/{draftId}`                  | any member | the draft                                      |
| `PATCH /campaign-drafts/{draftId}/steps/{step}`   | Editors    | 200 the whole draft                            |
| `DELETE /campaign-drafts/{draftId}`               | Editors    | 204                                            |

- **Steps:** `campaign`, `ad_set`, and since day 18 `ad` and `lead_collection` are open. `payment` and
  `review` (day 19) are in `steps` with `available: false`; a PATCH answers 409 `step_not_available`. Their
  keys in the answer are camelCase: `adSet`, `leadCollection`.
- **Save only what changed.** A field left out keeps its value, `null` clears it. Saving on blur or on
  "Next" both work; `{}` marks the step as started.
- **Each step:** `status` (`not_started` | `incomplete` | `invalid` | `valid`), `issues`, `warnings`,
  `savedAt`, `data`. Always render from the answer: saving step 1 can change step 2's issues.
- **Without `adAccountId`** the default ad account is used, or the only selected one. 409
  `ad_account_not_selected`: send the user to Connected Accounts. 409 `connection_not_active`: connect
  Facebook first.
- **Amounts and dates belong to the ad account:** use `adAccount.currency` and `adAccount.timezone`, not the
  business's. Dates are `2026-12-30T09:00` without an offset; `startsAtUtc` / `endsAtUtc` are for display.
  Show `adAccount.warnings` as in Connected Accounts.
- 409 `draft_submitted`: read only from then on. 409 `draft_changed`: reload and try again (rare).

### 2. Field errors

- **In the answer (200), saved:** `issues: [{ path, code, message }]`. `path` is inside the step's data:
  `budget`, `ageMin`, `locations.0.radiusKm`. `message` is plain English, ready to show under the field.
  Codes: `CAMPAIGN_STEP_ISSUE_CODES`. `required` alone means `incomplete`: show those after "Next", not while
  typing.
- **`warnings`** look the same and never block (`CAMPAIGN_STEP_WARNING_CODES`): no monthly spend limit yet,
  the limit is in another currency, Meta's minimum unknown just now, the budget may be too low.
- **Refused (400), nothing saved:** wrong shapes, `goal_not_available`, `unknown_asset`, `unknown_location`,
  `unknown_interest`, `unknown_saved_audience`, in `details.issues` as everywhere.

### 3. Step 1 and the goal flags

- `goals: [{ goal, available }]` on every draft: show all five from `CAMPAIGN_GOAL_OPTIONS` and lock those
  with `available: false` ("Coming soon"). Today only `leads` is open. Do not hard-code this: a flag opens a
  goal per business.
- `specialAdCategories` must be answered: `['none']` or one or more of `SPECIAL_AD_CATEGORY_OPTIONS`. Never
  preselect it: it is the advertiser's own declaration to Facebook.
- `targetingRules` on the draft says what step 2 may contain after that answer: lock the age range and
  gender, hide interests, saved audiences and postcodes, and use the smallest radius given.
- `budgetType` `daily` | `lifetime`; `budgetLevel` `campaign` (default) | `ad_set`. The amount itself is
  `budget` in step 2.

### 4. Step 2: search, saved audiences, estimate

| Route (after `/campaign-drafts/{draftId}`) | Query                         | Answer                                                              |
| ------------------------------------------ | ----------------------------- | ------------------------------------------------------------------- |
| `GET /targeting/locations`                 | `q`, `types?`, `countryCode?` | `{ data: [{ type, key, name, region, countryCode, countryName }] }` |
| `GET /targeting/interests`                 | `q`                           | `{ data: [{ id, name, path }] }`                                    |
| `GET /targeting/saved-audiences`           |                               | `{ data: [{ id, name, sizeLowerBound, sizeUpperBound }] }`          |
| `GET /audience-estimate`                   |                               | `{ status, lowerBound, upperBound }`, always 200                    |

- `q` has 2–80 characters. Wait about 300 ms after the last key: the limit is 60 calls a minute per user
  (429 with `Retry-After`). `types` is a comma list of `country,region,city,zip`.
- **Send back what the search returned:** `{ type: 'city', key, radiusKm? }`, `{ type: 'region', key }`,
  `{ type: 'zip', key }`, `{ type: 'country', key }`, or `{ type: 'business_address', radiusKm }` for the
  address in the Business Brain. Interests as `{ id }`. Names come from the server; never send them.
  `locations` and `interests` are always the whole list.
- A saved audience replaces locations, ages, gender and interests: clear those when one is picked.
- **Estimate:** call it after a save. Show the range only for `status: 'ready'`; for `audience_incomplete`,
  `no_estimate` and `unavailable` show a quiet "No estimate yet". It never blocks "Next".
- **503** (`meta_unavailable`, `meta_rate_limited`, `meta_not_configured`) on a search: "Facebook is not
  answering, try again". 409 `meta_reconnect_required`: Facebook must be connected again.

### 5. Privacy policy link

- New Business Brain field `links.privacyPolicy` ("Privacy policy page", https only). The website scan
  suggests it when it finds the page. It is part of `BRAIN_FIELDS`, so your Brain screen shows it.
- `POST /lead-forms`: `privacyPolicy` is now optional. Left out, the accepted link of the Brain is used
  (never a suggestion that was not accepted). Neither: 400 with the issue `privacy_policy_required` on
  `privacyPolicy`. In the builder: prefill the field from the Brain and let people change it.

### 6. Returning leads

- A **Lost** contact who sends a form again becomes **New**, with a timeline entry
  `lead_status.changed` (reason "Re-enquired", `data.cause: 're_enquired'`). A **Customer** stays a Customer.
- The notification `lead.new` now says which: "A lost lead enquired again", "An existing customer
  enquired" or "New lead from Facebook". Show its title as it comes.
- `ad_lead.received` on the timeline has the optional `previousLeadStatus`.

### 7. Your public form endpoint (Week 4): one way to find a contact

Do not look contacts up by phone or email yourself. Call `findOrCreateContact` from `@marketing-os/core`
inside `runSerializable(ctx.db, async (tx) => …)` with the raw values as typed; it cleans them, matches,
fills empty fields, flags possible duplicates, records consent and handles returning leads. Imports and
Meta leads use the same code. The exact call and what stays yours (your timeline entry, the
`lead.received` event, the notification) are in D19, "Day 17".

## Day 18: wizard steps 3 and 4, AI help, checklist, monthly spend limit

27 Dec 2026, branch `day-18-creatives-guardrails`. Contracts (source of truth), in
`packages/contracts/src/shared/`: `campaign-ad-steps.ts`, `campaign-checklist.ts`, `campaign-drafts.ts`,
`ad-spend.ts`. Decisions: D28 (steps 3 and 4, AI, checklist), D27 (spend limit). Everything is
**additive**; `steps.ad`, `steps.leadCollection` and `checklist` are optional in the schema only so that
older test data still parses: the server always sends them.

### 1. Step 3, the ad (your media picker)

`PATCH /campaign-drafts/{draftId}/steps/ad`, all fields optional, only what changed:
`{ format, cards: [{ mediaId, headline?, description? }], primaryText, headline, description, callToAction }`

- **Picker:** send the media library's **asset IDs**, never a URL. `cards` is always the whole list, in the
  order shown. `single_image` has 1 card, `carousel` 2 to 10 (more than 10 is a 400). A card without its own
  headline or description uses the ad's.
- Offer **ready JPG and PNG images** only. WebP, GIF, video, too small or the wrong shape are saved and come
  back as an issue on `cards.0.mediaId`, with a message to show at that card. The numbers are in
  `AD_STEP_LIMITS.image`. An ID that is not in this business's library is a 400 `unknown_media`.
- **`cards[].imageStatus`:** `waiting` | `sent` | `refused`. Sending to Facebook happens in the background;
  do not block "Next" on `waiting`. For `refused`, ask for another image (saving `cards` again tries once
  more).
- **Buttons:** show `steps.ad.callToActions` with the labels of `CALL_TO_ACTION_OPTIONS`. The list changes with
  step 4, and step 3 can become `invalid` when the chosen button no longer fits: render from the answer.
- **Text counters:** `AD_STEP_LIMITS.recommended[format]`. Longer is a warning (`text_may_be_cut`), not an error.
- Preview: your own media URLs plus these texts. The answer has no image address.

### 2. Step 4, lead collection

`PATCH /campaign-drafts/{draftId}/steps/lead_collection` `{ method?, leadFormId?, landingPageUrl? }`

- Show the three `LEAD_METHOD_OPTIONS` and lock those with `available: false` in
  `steps.leadCollection.methods` (WhatsApp today).
- **Instant form:** list with `GET /lead-forms`, or make one with `POST /lead-forms` (day 16) and save its ID.
- **Landing page:** a full `http(s)://` address. After Week 4 your page picker can fill the same field. This save
  opens the page once, so it can take up to about 10 seconds: show a spinner.
- The form and the address are both kept when the method changes, so switching back loses nothing.

### 3. AI help

| Route (after `/campaign-drafts/{draftId}`) | Body                   | Answer                                                                             |
| ------------------------------------------ | ---------------------- | ---------------------------------------------------------------------------------- |
| `POST /ad-copy`                            | `{ language?, wish? }` | `{ language, variants: [{ primaryText, headline, callToAction, why }], credits }`  |
| `POST /audience-suggestions`               |                        | `{ suggestions: [{ name, why, locations, interests, notFound, apply }], credits }` |
| `POST /policy-check`                       |                        | `{ checkedAt, flags: [{ topic, field, quote, reason, suggestion }], credits }`     |

- Editors and up. All three accept `Idempotency-Key`: send one per click, so a repeat costs nothing.
- **Nothing is saved until the person chooses.** Ad copy: always three variants. Show `why` under each; on
  "Use this" fill the fields, let people edit, then PATCH step 3. Audience: show `name`, `why`, places and
  interests; on "Use this" send `apply` unchanged as the body of `PATCH …/steps/ad_set`. `notFound` are words
  Facebook does not know: "Search for these yourself".
- `language` is one of `LANGUAGE_OPTIONS`; left out, the first language of the Business Brain. `why` is
  always English.
- **Policy check** is advice and never blocks. The last result is in `steps.ad.policyCheck` and disappears when
  the texts change.
- No cost notice needed (light and medium tasks); show `credits` as you do elsewhere.
- **When AI cannot help**, keep the fields usable and show the message: 503 (`ai_paused`, `ai_unavailable`,
  `ai_answer_unusable`: "Try again"), 429, 409 `brain_too_empty` (link to the Business Brain), 409 `no_ad_text`
  (policy check before any text is saved).

### 4. The checklist

`checklist: { ready, items: [{ key, label, status, reason, nextStep, fixIn }] }` comes with every draft answer.

- `status`: `pass` | `warning` | `fail`. **`ready: false` while one item fails:** disable "Submit". Warnings never
  block.
- Show `label`, `reason` and `nextStep` as they come; only items that apply are listed, in a fixed order. `fixIn`
  says where the button should lead: `campaign`, `ad_set`, `ad`, `lead_collection`, `connected_accounts`,
  `spend_limit`.
- "Check again" is `POST /campaign-drafts/{draftId}/checklist` (Editors, no body, answers with the draft): it
  opens the landing page again. For the rest, reading the draft is enough. After a change in Facebook itself:
  Refresh in Connected Accounts first.
- Keys, for icons: `steps_complete`, `ad_account`, `payment_method`, `spend_limit_set`, `budget_within_limit`,
  `special_ad_category`, `facebook_page`, `pixel`, `images`, `privacy_link`, `landing_page`, `ad_policy`.

### 5. Monthly spend limit

| Route (after `/connections/meta/ad-accounts/{adAccountId}`) | Who          | Answer                                               |
| ----------------------------------------------------------- | ------------ | ---------------------------------------------------- |
| `GET /spend-limit`                                          | any member   | `{ adAccount, limit, setAt, setBy, suggestion }`     |
| `PUT /spend-limit` `{ limit: { amountMinor, currency } }`   | Owner, Admin | the same; 400 `other_currency`, `must_be_above_zero` |

- `{adAccountId}` is our asset ID (`draft.adAccount.assetId`). The limit is per ad account, in **its** currency.
- `limit: null` means not set, and nothing can be published. Prefill the field with `suggestion.limit` and say
  where it is from (`suggestion.basedOn`, the onboarding answer): "From your answer: ₹25,000 – ₹50,000". It
  counts only after an Owner or Admin saves it. `suggestion` is `null` when there is no answer or the ad account
  is not in rupees: leave the field empty.
- Put it in the wizard next to the budget and on the ad account in Connected Accounts. For an Editor show it
  read-only: "Ask an Owner or Admin".
- From day 19, publishing or raising a budget above the limit answers 409 with `details.reason`
  `monthly_spend_limit_exceeded` or `monthly_spend_limit_not_set`. Show the message.

## Day 19: submit, publish status, payment method, retry and delete

28 Dec 2026, branch `day-19-publish`. Contract (source of truth):
`packages/contracts/src/shared/campaigns.ts`. Decision: D29. Everything is **additive**;
`checklist.canSubmit` and the draft's `campaignId` are optional in the schema only so that older test data still
parses: the server always sends them.

**Publishing is switched off everywhere for now.** You can build and test the whole flow: a submitted campaign
ends as `publishing_off`, and nothing is made on Facebook.

### 1. Routes

| Route                                          | Who                  | Answer                                              |
| ---------------------------------------------- | -------------------- | --------------------------------------------------- |
| `POST /campaign-drafts/{draftId}/submit`       | Owner, Admin, Editor | 202 the campaign. Body `{ reason? }` or `{}`        |
| `GET /campaigns?cursor&limit&status`           | any member           | `{ data, nextCursor }`, newest first                |
| `GET /campaigns/{campaignId}`                  | any member           | the campaign, with `progress`, `problem`, `actions` |
| `POST /campaigns/{campaignId}/retry`           | Owner, Admin, Editor | 202 the campaign                                    |
| `POST /campaigns/{campaignId}/delete-created`  | Owner, Admin, Editor | 202 the campaign                                    |
| `POST /campaigns/{campaignId}/recheck-payment` | Owner, Admin, Editor | 200 the campaign                                    |

Send an `Idempotency-Key` with submit, retry and delete-created.

### 2. Submit

- Enable "Submit" on **`checklist.canSubmit`**, no longer on `ready`: a missing payment method is still shown
  as a `fail`, but does not stop the submit.
- It opens the landing page once more: up to about 10 seconds, so show a spinner.
- `reason` is an optional note for the approver. Offer it to Editors.
- Then go to the campaign (`id`). The draft is `submitted`, cannot be changed, and names its `campaignId`.
  Submitting again gives the same campaign.
- 409, by `details.reason`: `checklist_not_ready` (`details.items` are the failed items: show them like the
  checklist), `monthly_spend_limit_exceeded`, `monthly_spend_limit_not_set`, `currency_not_supported`,
  `draft_submitted` (read the draft again). Show `message`.

### 3. Statuses

Show `statusText` as it comes. While `inProgress` is true, read the campaign again every 3 to 5 seconds.

| `status`               | Meaning                                           | What to offer                                       |
| ---------------------- | ------------------------------------------------- | --------------------------------------------------- |
| `waiting_for_approval` | an Owner or Admin has to approve it               | link to the approval (`approval.id`)                |
| `publishing`           | being made, or being switched on                  | `progress`                                          |
| `waiting_for_images`   | goes on by itself                                 | `progress`                                          |
| `publishing_off`       | publishing is switched off for this workspace     | `problem`, Retry, Delete                            |
| `failed`               | a step failed; nothing runs                       | `problem`, Retry, Delete                            |
| `needs_payment_method` | complete, paused                                  | the payment window, Check again, Delete             |
| `blocked`              | complete, paused: a last check said no            | `problem`, Retry, Delete                            |
| `scheduled`            | complete, paused until `startsAt`                 | link to Scheduled Tasks (`scheduledTaskId`), Delete |
| `active`               | switched on; `delivery.status` is Facebook's side | nothing yet (day 20)                                |
| `deleting`             | being deleted                                     |                                                     |
| `deleted`              | gone before it ran; the draft is open again       | link to the draft (`draftId`)                       |
| `not_approved`         | rejected, cancelled or expired; the draft is open | link to the draft                                   |

- **Show buttons from `actions`** (`retry`, `deleteCreated`, `recheckPayment`), not from the status, and hide them
  from Viewers.
- `progress` is always the same six steps (`images`, `campaign`, `ad_set`, `creative`, `ad`, `activate`), each
  `waiting`, `done` or `failed`.
- `active` does not mean people see the ad yet: `delivery.status` is mostly `in_review` at first. Values:
  `in_review`, `running`, `rejected`, `paused`, `payment_needed`, `with_issues`, `deleted`, `unknown`. It is read once,
  when the campaign is switched on; day 20 keeps it up to date.

### 4. Waiting for approval

- The item is in the Approvals inbox with action type `meta.campaign.publish` and a summary in plain words. Approve
  and reject are the routes you have.
- Approving runs the checklist and the spend limit again. A 409 there leaves the item waiting: show the message.
- Rejected, cancelled or expired: the campaign is `not_approved` and the draft can be changed and submitted again.

### 5. Payment method

1. Show the problem and a button "Add a payment method" that opens **Meta's own payment window** for
   `adAccount.externalId`. Never a card form of ours.
2. When the window closes, and on a "Check again" button, call `recheck-payment`.
3. The answer is `publishing` (found, it goes on) or still `needs_payment_method` ("Facebook does not show a payment
   method yet").

### 6. After a failure

- `problem: { step, code, message, nextStep }`: show `message` and `nextStep`.
- **Retry** goes on from the step that failed; nothing is made twice. It can answer 409 with a spend limit reason.
- **Delete what was created:** ask first ("The paused campaign is deleted on Facebook. Your draft stays."). It ends as
  `deleted`; the draft is then open and a new submit makes a new campaign.
- `campaign_state` (409) means the status changed meanwhile: read the campaign again.

### 7. Other

- Notifications: `campaign.needs_attention` and `campaign.live`, with path `/ads/campaigns/{campaignId}`. **That page
  does not exist in the web app yet**; tell us if you want another path.
- Moving the start in Scheduled Tasks can answer 409 with a spend limit reason or `start_after_end`, and an Editor's change
  waits for approval.
- **For your Week 4 forms:** landing pages get `utm_source=facebook`, `utm_medium=paid`, `utm_campaign=<campaign ID>` and
  `utm_content=<ad ID>`. A tag the address had already is kept, so check that `utm_campaign` is one of our IDs before
  you look it up.
- **`getMediaForAds(ctx, mediaIds)`** is not on `main` yet, so the ads code still reads your tables in one marked place
  (`packages/gateway/src/meta/media-read.ts`). Two requests: also return `sizeBytes` (Meta's 30 MB limit), and
  put it where `packages/gateway` can import it (a package, not `apps/`).

## Day 20: numbers, pause, resume, budget and pause all

28 Dec 2026, branch `day-20-campaign-management`. Contract (source of truth):
`packages/contracts/src/shared/campaigns.ts`. Decision: D30. Everything is **additive**, except
the two new values of `status` (`paused`, `ended`); new fields are optional in the
schema only so that older test data still parses: the server always sends them.

**Rule from now on:** Adding a value to an enum (for example a new status) is NOT a safe additive change for Dev B: her screens
list every value. Announce new enum values to Dev B before the PR, in the contract notes, so she can add them first.

### 1. Routes

| Route                                 | Who                  | Answer                                                          |
| ------------------------------------- | -------------------- | --------------------------------------------------------------- |
| `GET /campaigns?from&to&status`       | any member           | as before, each with `results`; plus `warnings`                 |
| `GET /campaigns/{campaignId}?from&to` | any member           | plus `adSets` (each with `ads`), all with `results`; `warnings` |
| `POST /campaigns/{campaignId}/pause`  | Owner, Admin, Editor | 202 the campaign. No body                                       |
| `POST /campaigns/{campaignId}/resume` | Owner, Admin, Editor | 202 the campaign. No body                                       |
| `PUT /campaigns/{campaignId}/budget`  | Owner, Admin, Editor | 202 the campaign. Body `{ budget: { amountMinor, currency } }`  |
| `POST /campaigns/pause-all`           | Owner, Admin         | 202 `{ campaignIds }`. Body `{}` or `{ adAccountExternalId }`   |

Send an `Idempotency-Key` with all four writes.

### 2. The list and its numbers

- `results`: `spent`, `leads`, `costPerLead` (null without leads: show a dash) and `syncedAt` (null: "No numbers
  yet"). Show "Updated …" from `syncedAt`: numbers are read once an hour.
- `from` and `to` are days (`2027-01-14`) in the ad account's timezone, both included. They change the numbers, never
  which campaigns are listed. Without them: everything so far.
- New statuses: **`paused`** (with `pausedReason`) and **`ended`**. The web app knows both since
  Dev B's PR #76.

| `pausedReason`  | Say                                                     |
| --------------- | ------------------------------------------------------- |
| `person`        | Paused                                                  |
| `ai`            | Paused by the AI, after approval                        |
| `monthly_limit` | Paused: the monthly limit is reached. Link to the limit |
| `outside`       | Paused in Meta Ads Manager                              |

### 3. Buttons and what happens after a click

- Show buttons from `actions.pause`, `actions.resume` and `actions.editBudget`, and hide them from Viewers.
- The answer is 202: Facebook is asked in the background. `change: { kind, status, budget, message, nextStep }`:
  - `in_progress`: `inProgress` is true, so read again every 3 to 5 seconds as on day 19. **Status and budget stay the old
    ones until Facebook has said yes.** Show "Pausing…", not "Paused".
  - `failed`: show `message` and `nextStep`. It stays until the next change. For a failed pause make it loud: the
    campaign may still be spending.
- **Pause** never asks for approval from a person, and works when publishing is switched off. Keep it possible while a
  resume or budget change is under way.
- **Resume** can fail after the click with a reason (payment, limit, lead form, switched off): that is
  `change.status: failed`, and the campaign stays paused.

### 4. Budget and approval

- The budget is per day or in total, as the campaign's budget is. The currency must be the ad account's.
- **Changed on 30 Dec 2026 (D39).** A cut goes through at once, for everyone. A raise within 20 % and ₹2,000 of the budget at the start
  of the day goes through. Above either one an Owner's or Admin's goes through, an **Editor's waits**: `pendingApproval: { id, change: 'budget' }`, and the budget stays as it is. Show "Waits for
  approval" with a link to the inbox. New action types there: `meta.campaign.budget`, and from the AI
  `meta.campaign.pause` and `meta.campaign.resume`.
- 409 by `details.reason`: `monthly_spend_limit_exceeded`, `monthly_spend_limit_not_set`, `change_in_progress`,
  `change_pending`, `budget_changed` (read the campaign again), `campaign_state`. Show `message`.

### 5. Pause all

- A red button on the campaign list for Owners and Admins. Ask first: "Pause every running campaign on Facebook?"
- It also stops campaigns being published (they become `blocked` with the problem `stopped_by_pause`; Retry goes on) and
  pauses starts still to come (resume those in Scheduled Tasks).
- `campaignIds` empty: nothing was running. That is not an error.

### 6. Warnings

`warnings: { code, adAccount, message, nextStep }[]`, on the list and on one campaign. Show them above the list, as they
come.

| `code`                      | Meaning                                               | Suggested look |
| --------------------------- | ----------------------------------------------------- | -------------- |
| `no_account_spending_limit` | no spending limit is set in Meta itself (`spend_cap`) | information    |
| `monthly_limit_near`        | 80 % or 90 % of the monthly limit is spent            | warning        |
| `monthly_limit_reached`     | reached: the ad account's campaigns are paused        | error          |

- The checklist has one more item, `account_spending_limit`. It is only ever a warning.
- `GET …/ad-accounts/{id}/spend-limit` now has `spentThisMonth: { month, spent, percent, syncedAt }` (null until the
  first sync): enough for a progress bar.

### 7. Badge "Changed outside Marketing OS"

`outsideChange: { at, fields }`, null when never. `fields`: `name`, `status`, `budget`, `end_date`. Our record already has the
new values: the badge only explains why they changed. It stays, so show it with its date, or only for some days.

### 8. Notifications

`campaign.pause_failed`, `campaign.change_failed`, `campaign.ad_rejected`, `campaign.budget_nearly_spent` with path
`/ads/campaigns/{campaignId}`; `ads.monthly_limit_near` and `ads.monthly_limit_reached` with path `/ads/campaigns`.
The campaign page exists since your day 19.

## Day 21: Meta dashboard, Explain, campaigns on hold, draft version

28 Dec 2026, branch `day-21-meta-dashboard`. Contracts (source of truth):
`packages/contracts/src/shared/meta-dashboard.ts` (new), `campaigns.ts`, `campaign-drafts.ts`, `approvals.ts`.
Decision: D31. The contract is pushed first; the server follows on the same branch.

### 1. New enum values, before anything else

| List                        | New value          | Does it break a screen that lists every value?                                  |
| --------------------------- | ------------------ | ------------------------------------------------------------------------------- |
| `CAMPAIGN_CONFLICT_REASONS` | `campaign_on_hold` | No list of all values in the web app today: the server's `message` is shown     |
| `CAMPAIGN_CONFLICT_REASONS` | `draft_changed`    | No. The same word exists in `CAMPAIGN_DRAFT_CONFLICT_REASONS`; show the message |

**No status, problem code, pause reason or approval status is added.** New lists of their own: `CAMPAIGN_HOLD_KINDS`
(`pause_all`, `monthly_limit`), `META_DASHBOARD_METRICS`, `META_PACES` (`slow`, `on_track`, `fast`),
`META_DASHBOARD_CONFLICT_REASONS` (`no_numbers`), `EXPLAIN_REFUSED_CODES` (`currency_required`).

New fields on answers you already read are optional in the schema only so that your test data still parses; the
server always sends them.

### 2. Campaigns on hold

"Pause all" and the monthly limit put every campaign they stop on hold, so that nobody starts it again by accident.

- `hold: { kind, at, by, reason }` on every campaign in the list and on the campaign page; null: not on hold.
  `reason` is plain English: show it as it comes, with the date and `by.name`.
- `actions.retry` is false while it is on hold. `actions.resume` is true, **also when the status is not `paused`**: a
  campaign stopped while it was being published, or a start still to come, is taken off hold with the same button.
- **Only an Owner or Admin may resume it.** Hide the button for Editors while `hold` is set and say "An Owner or Admin
  has to resume this campaign." An Editor who asks anyway gets 409 `campaign_on_hold`.
- `monthly_limit`: resuming works only after the limit is raised or the new month began. Before that: 409
  `campaign_on_hold` with what to do. Link to the limit.
- The hold goes away when the campaign really runs again (or is planned again), not at the click. All checks run first;
  one that fails leaves it on hold, with the reason in `change` or `problem`.
- **`active` and on hold at the same time is possible:** the pause did not reach Facebook, or someone switched it on in Ads
  Manager. Both `actions.pause` and `actions.resume` are then true.
- Scheduled Tasks: "Resume", "Run now" and "Retry" of a held start answer 409 `campaign_on_hold`: show the message and link to
  the campaign, where it is resumed. Moving the start stays possible; it stays on hold.
- `recheck-payment` answers the same 409 while it is on hold.

### 3. Draft version

- `GET /campaign-drafts/{draftId}` and every save answer `version`. It goes up with every saved change.
- **Please send it with submit:** `{ "version": 7, "reason": "…" }`, the version of the draft on the review screen. It
  is optional until your screen sends it; then we make it required.
- 409 `draft_changed` on submit: someone changed the draft meanwhile. Load it again and show it.
- 409 `draft_changed` on **approve**: the draft, or something it would publish (Page, lead form, business address), changed
  since it was sent. The approval is closed (`status: cancelled`, new field `stale: true`) and the draft is open again.
  Show the message, refresh the inbox, and show stale approvals as "Changed since it was sent" instead of "Cancelled".

### 4. The dashboard

`GET /meta/dashboard?from=2027-01-01&to=2027-01-14`, any member. Without days: the last 30 days, today included.

- **One part per currency** in `currencies`, never converted. Usually one. Empty: no numbers yet.
- `totals`, `previous` and `change` (percent) have the same nine numbers: `spent`, `impressions`, `dailyReach`,
  `dailyFrequency`, `clicks`, `ctr`, `cpm`, `leads`, `costPerLead`. Null: nothing to divide by; show a dash. A higher
  `costPerLead` or `cpm` is bad news: do not colour every rise green.
- **`dailyReach` is people on an average day.** Facebook counts people per day and the same person comes back, so days
  cannot be added up. The average is over the days on which ads were shown. Call it "Reach (daily average)", never "people reached this month".
- `byDay` has every day of the period, zeros included: ready for a chart.
- `campaigns`: the most spent first, at most 100; `moreCampaigns` counts the rest.
  - `pacing`: spend against the budget since it started; `pace` `slow`, `on_track` or `fast`. Null: not running, or too
    early to say.
  - `fatigue`: people see the ad too often and click less. Show `message` and `nextStep`.
- `best` and `worst`: by cost per lead, among campaigns with at least 5 leads. When there is only one, it is `best` and
  `worst` is null. Whenever one of them is null, show `bestWorstNote`.
- `adAccounts[].month`: this month against the monthly limit, whatever days are shown. `warningLevel` is 80, 90 or 100;
  `projected` is where the month ends if it goes on like this. **It counts the whole ad account**, campaigns made in Ads
  Manager included, so it can be more than `totals.spent`.
- `latestLeads`: the newest 10, without phone and email. Link each to the lead.
- `syncedAt`: show "Updated …". Numbers are read once an hour.

### 5. The Explain button

`POST /meta/dashboard/explain` with `{ "metric": "costPerLead", "from": "…", "to": "…" }`, and `currency` when the
dashboard shows more than one. Owner, Admin and Editor; hide it from Viewers.

- Only on a click, never when the page opens: it uses credits (a medium task, no cost notice). Takes up to about 20 seconds.
- Answer: `explanation`, `nextSteps` (none to three; only text, nothing happens by itself), `explainedAt`, `cached`,
  `credits`. The same question within 24 hours is answered from memory and is free (`cached: true`).
- Use the days of the dashboard's `period`, so the explanation and the screen show the same numbers.
- 409 `no_numbers`: nothing to explain. 503: AI cannot help now. Show `message` in both; the dashboard stays as it is.
