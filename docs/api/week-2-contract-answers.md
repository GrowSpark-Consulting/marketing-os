# Week 2 contract answers (Developer A → Developer B)

18 Dec 2026, day 8. Answers to `apps/web/docs/contract-requests/` (brain, brain-ai-and-brochure,
onboarding-and-dashboard, contacts, contacts-import-export, r2-storage-conventions) and the review of
`apps/web/docs/media-library-proposal.md`. Item numbers match the request docs. The contracts are the
source of truth: `packages/contracts/src/shared/` (route list and rules in each file's header).
Decisions: D17 Brain, D18 onboarding, D19 contacts, D20 storage, D21 media address, D22 media ownership.

Endpoints are not built yet (Brain day 8, scan/Write with AI/brochure day 9, onboarding day 10,
contacts day 11, import/export day 12). Build MSW mocks that parse fixtures with these schemas.

**Update 18 Dec, day 9:** `packages/storage` landed on **day 9** (not day 12): signed uploads and
downloads work locally against MinIO (`pnpm infra:up`, then `pnpm storage:setup`; CORS allows
`http://localhost:3000`). Developer B can start the media library's server side now (D22, day 9
note). The R2 buckets on staging wait for the Cloudflare account (staging runbook section 10).

## Day 13/15 answers for Developer B (Connect with Facebook is live; ad account checks)

23 Dec 2026, day 13. Branch `day-13-meta-connect`. Answers to
`apps/web/docs/contract-requests/meta-ad-account-checks.md` (numbers match) and notes on the routes in
`shared/connections.ts` (D23). Every contract change is **additive and optional**: your mocks
(`apps/web/src/mocks/connections.ts`) still parse.

### Answers

1. **Spend cap: yes.** `adAccountAssetSchema` has `spendCap: Money | null` (null when the account has
   none; Meta's `"0"` means none) and `amountSpent: Money | null`, both in the account's currency,
   minor units (rule 16). "Spend cap reached" is `cannotRunReason: 'spend_cap_reached'` (below), so
   you do not compare the two yourself.
2. **Linked Page: a list.** `linkedPageExternalIds: string[]`: the Pages the ad account may promote
   (Meta's `promote_pages`), filtered to the Pages the client shared with us. Rule for the screen: the
   Page check passes when at least one **selected, usable** Page is in that list; an empty list means
   none of the shared Pages can be used with this account.
3. **Meta's reason: yes, as our own fields.** `disableReason` (enum `META_DISABLE_REASONS`, mapped from
   Meta's numeric `disable_reason`, `null` when none), plus the summary the screen needs:
   `canRunAds: boolean`, `cannotRunReason` (enum `AD_ACCOUNT_CANNOT_RUN_REASONS`, `null` when
   `canRunAds`), `metaReasonText` (our plain-words sentence for that reason, never Meta's free text) and
   `nextStep` (what the client does, e.g. "Add a payment method in Meta Billing"). Mapping:

   | Meta `account_status`             | `cannotRunReason`                 |
   | --------------------------------- | --------------------------------- |
   | 1 active, no payment method       | `no_payment_method`               |
   | 1 active, spent ≥ spend cap       | `spend_cap_reached`               |
   | 1 active otherwise                | `null` (`canRunAds: true`)        |
   | 2 disabled                        | `disabled` (with `disableReason`) |
   | 3 unsettled, 8 pending settlement | `unsettled_payment`               |
   | 9 in grace period                 | `in_grace_period`                 |
   | 7 pending risk review             | `pending_review`                  |
   | 100 pending closure               | `pending_closure`                 |
   | 101 closed                        | `closed`                          |
   | anything else                     | `other`                           |

   A payment method we cannot see (the connection lacks the Manage task on the account) is
   `hasPaymentMethod: null` with the warning `payment_method_unknown`, not a refusal.

4. **Default Page: a separate resource.** `GET`/`PUT …/connections/meta/defaults`
   `{ adAccountId, pageId }` (our asset IDs, `null` clears). Owner or Admin (`business.settings`), no
   recent sign-in: choosing among already-selected assets changes no connected account (the selection
   still needs Owner + recent sign-in). Each must be selected, usable and of the right kind in an
   `active` or `expiring` connection; else 400 with `details.issues[].code` in `DEFAULTS_ISSUE_CODES`
   (`unknown_asset`, `wrong_kind`, `not_selected`, `asset_not_usable`) or 409 `connection_not_active`.
   Disconnect, a deauthorise, deselecting the asset, or a sync that finds it gone or unusable clears it
   (logged `meta.defaults_changed`). One default ad account and one default Page per business.
5. **Currency and time zone: warnings, not refusals.** The sync adds `currency_mismatch` and
   `timezone_mismatch` to the ad account's `warnings` when they differ from the business's, so every
   screen agrees. You can drop your own comparison.
6. **Pixel window: 7 days, set by the sync.** `META_PIXEL_QUIET_DAYS = 7` in the contract; the sync
   adds `pixel_not_receiving_events` when the Pixel has never fired or last fired more than 7 days
   before the sync. Drop `PIXEL_RECENT_DAYS` and trust the warning (it is as fresh as `syncedAt`).
7. **Refresh: yes.** `POST …/assets/refresh` → 202 `{ jobId }` (Owner, Admin; rate-limited 20 an hour
   per user). `GET …/jobs/{jobId}` serves it (`name: 'meta.assets_sync'`), and `syncing` on
   `GET …/assets` is `true` from the moment the job is queued until it finishes or finally fails. A
   second Refresh while one runs returns the same `jobId`. Each ad account also has `lastCheckedAt`.
8. **Routes:** all of `shared/connections.ts` lands with this pull request (day 13), including the
   defaults route and the checks above. The daily re-check of ad accounts (day 15 sync) is a TODO in the
   daily token-health job; today assets and checks refresh on connect and on Refresh.

### Contract changes against your mocks (all optional, additive)

- `adAccountAssetSchema`: `spendCap`, `amountSpent`, `linkedPageExternalIds`, `canRunAds`,
  `cannotRunReason`, `disableReason`, `metaReasonText`, `nextStep`, `lastCheckedAt`.
- `ASSET_WARNINGS`: + `currency_mismatch`, `timezone_mismatch`.
- New: `AD_ACCOUNT_CANNOT_RUN_REASONS`, `META_DISABLE_REASONS`, `META_PIXEL_QUIET_DAYS`,
  `metaDefaultsSchema`, `updateMetaDefaultsRequestSchema`, `DEFAULTS_ISSUE_CODES`.
- `NOTIFICATION_TYPES`: + `meta.connection_expiring`, `meta.connection_needs_reconnect` (to Owners,
  link `/settings/connections`).
- `ACTIVITY_ACTIONS`: + `meta.connected`, `meta.reconnected`, `meta.disconnected`,
  `meta.assets_selected`, `meta.defaults_changed`, `meta.needs_reconnect`, `meta.token_checked`,
  `meta.data_deletion_completed`.

### How the web app uses the flow

- **Callback page** passes only `{ code, state }` to `POST …/connections/meta/complete` (as it does
  now); the business ID comes from your sessionStorage. Never send anything else from the URL.
- **Re-login:** start, complete, disconnect and the selection are Owner + recent sign-in: 403
  `reauth_required` before the body is read, so `useReverifiedAction` can re-verify and retry
  `complete` with the same state (it is not used up). Other roles get 403 `role_not_allowed`.
- **Errors:** 409 `connect_state_invalid` (expired, used, or another user's state: start again), 409
  `meta_code_rejected`, 409 `connection_not_active`, 409 `meta_reconnect_required` (a Meta call found
  the token dead; the connection is now `needs_reconnect`), 503 `meta_not_configured` /
  `meta_unavailable` / `meta_rate_limited` (with `Retry-After` when Meta says how long).
- **Statuses:** `not_connected`, `active`, `expiring` (access ends within 7 days), `needs_reconnect`
  (`reconnectReason`: `missing_permissions` with `missingPermissions`, `token_expired`,
  `token_invalid`, `access_removed`), `disconnected` (`disconnectedBy` is a member, or the system for
  Meta's data-deletion callback).
- **Deletion status page** `/meta/data-deletion?code=…` reads the public
  `GET /api/v1/connections/meta/data-deletion/{code}`; `supportEmail` is now always sent (platform
  setting `support.email`, proposed `mccarthylabs.sg@gmail.com`, pending Raja).

## Day 12 notes for Developer B (contact import and export are live)

The routes in `shared/contact-imports.ts` now work against the real API (branch `day-12-import-export`).
Rules: D24 (new), D19, D20. Every change is additive: your mocks still parse. Storage rules for the
media library: `docs/api/storage-conventions.md`. Events: `docs/events/README.md`.

**Import wizard flow** (base `/api/v1/businesses/{businessId}/contacts`):

1. **Choose a file:** `POST /imports` `{ fileName, contentType, sizeBytes }` → 201 `{ import, upload }`.
   CSV or `.xlsx`, 20 MB. 400 issues on `contentType`/`sizeBytes`: `file_type_not_allowed`,
   `extension_mismatch`, `file_too_large`.
2. **Upload:** `PUT upload.url` with exactly `upload.headers` and the file (15 minutes).
3. **Done uploading:** `POST /imports/{id}/complete` → 202, status `reading`. Poll `GET /imports/{id}`
   every 2 s. It ends at `preview_ready` or `failed` with a `failureReason` (`wrong_type`,
   `empty_file`, `no_header_row`, `too_many_rows` (over 50,000), `unreadable`,
   `password_protected`, `upload_missing`, `upload_expired`).
4. **Mapping step:** the `preview` has `columns`, `rows` (up to 20), `totalRows`, `fields`,
   `suggestedMapping`, and the new `headerRowNumber?` and `csv?`.
   - Each suggestion: `{ column, field, confidence?, reason?, source? }`. `field: null` = not placed.
   - `source`: `header` (the column name), `values` (looks like emails/phones), `ai` (light AI task,
     at most 5 sample values per column), `none`. Show `reason` as a hint and `confidence`
     (`high`, `medium`, `low`) as a badge; pre-select only `high` and `medium` if you like.
   - Without AI (over allowance, AI down) the suggestions come from the rules alone; nothing fails.
   - `headerRowNumber`: the row (1-based) taken as the header, when it was not row 1.
   - `csv { encoding, delimiter }`: what was detected, for a "Read as …" note.
   - Fields include `firstName`, `lastName`, `leadStatus`, `customerValue` (new) and custom fields
     (`custom:{fieldId}`).
5. **Existing contacts step:** `matchRule`, labels in `CONTACT_IMPORT_MATCH_RULE_OPTIONS`:
   `fill_empty` (default, recommended), `skip`, `create_duplicate`. Two contacts are never merged.
6. **Consent step:** per channel (WhatsApp, email) for the whole import, `IMPORT_CONSENT_OPTIONS` (D19).
   `consented` needs the exact wording (`note`). An import never replaces a consent record a contact
   already has. **Wording approved by Raja, 30 Dec 2026** (D19): use `IMPORT_CONSENT_OPTIONS`, see `week-6-contract-answers.md`, section 11.
7. **Start:** `POST /imports/{id}/start` `{ mapping, consent, matchRule? }` → 202 `importing`.
   400 issues: `unknown_column`, `unknown_field` (on `mapping.i.column` / `mapping.i.field`),
   `field_mapped_twice`, `identifier_missing`, and a missing wording on `consent.<channel>.note`.
   409 `invalid_state` if not `preview_ready`.
8. **Progress:** poll `GET /imports/{id}`: `progressPercent`, `counts` (`processedRows` of
   `totalRows`; `created`, `updated`, `skipped`, `duplicates`, `failed`), `importTag` (e.g. "Import 19 Dec 2026": every
   imported contact gets this tag, so "View imported contacts" = the list filtered by that tag).
9. **Cancel:** `POST /imports/{id}/cancel`. Before start it ends at once (`cancelled`). While importing
   it sets `cancelRequested: true` and stops after the current batch of 500; contacts already imported
   stay. 409 once ended.
10. **Result:** `completed` (or `cancelled`/`failed`). When `hasErrorReport`,
    `POST /imports/{id}/error-report-link` → `{ url, fileName, expiresAt }` (15 minutes). The CSV has
    Row, Column, Value, Reason in plain words (rows not imported, and notes such as "second phone
    left out"). Report and file are deleted 7 days after the import.
11. **History:** `GET /imports?cursor&limit` (newest first; `preview` is null in the list).

**Export:**

- `POST /exports` with the list's filters (`contactFiltersSchema`; "Leads only" = `LEADS_PRESET`,
  lead status new or contacted) → 202 `queued`. Poll `GET /exports/{id}` until `completed`
  (`rowCount`, `fileName`, `fileExpiresAt`) or `failed` (`too_many_rows` over 100,000: narrow the
  filters).
- `POST /exports/{id}/link` → `{ url, fileName, expiresAt }`, 15 minutes; a new link can be made
  until `fileExpiresAt` (24 hours), then 409 `export_expired` (start a new export).
- `GET /exports` lists them. Owner and Admin only (`contacts.export`); Editors and Viewers get 403,
  so hide the button for them.
- The CSV opens in Excel with Indian scripts intact (UTF-8 with BOM); formula-looking cells start with `'`.

**Imported contacts are not new leads.** The timeline shows `contact.created` with
`{ source: "import", importId }` and `contact.imported`. Nothing for an imported contact may start a
lead reply, welcome message or "new lead" notification: anything you build on `contact.created` must
ignore `source: "import"` (docs/events/README.md).

**Statuses are unchanged** (`uploading`, `reading`, `preview_ready`, `importing`, `completed`,
`failed`, `cancelled`), as your screens use them.

**No local storage?** With `STORAGE_ENDPOINT` empty, import create/complete, error-report link,
export create and link answer 503 `SERVICE_UNAVAILABLE`; the rest works.

## Day 11 notes for Developer B (contacts core is live)

The contact routes in `shared/contacts.ts` now work against the real API (branch `day-11-contacts`).
Import and export (`shared/contact-imports.ts`) come on day 12. All contract changes are additive:
nothing your mocks parse became required.

**Live routes** (base `/api/v1/businesses/{businessId}/contacts`):

- Contacts: list, create, get, edit, soft delete, restore.
- `lead-status`, `timeline`, `notes`.
- `consents`: GET is the history, POST records consent or a withdrawal by hand.
- `erase`: "delete my data".
- `tags` (list, rename, delete), `fields` (list, create, edit, archive).
- `duplicates`: list, count, dismiss.

**Validation issues.** Errors are 400 `VALIDATION_ERROR`. `path` is a dotted string, for example
`phone`, `customFields.<fieldId>` or `choices.0.id`.

| Code                      | Path                     | When                                                                                        |
| ------------------------- | ------------------------ | ------------------------------------------------------------------------------------------- |
| `invalid_phone`           | `phone`                  | The number is not valid for the business country (full check: `52345 67890` fails in India) |
| `phone_or_email_required` | `phone`                  | An edit would leave neither a phone nor an email                                            |
| `currency_mismatch`       | `customerValue.currency` | The customer value is not in the business currency                                          |
| `unknown_field`           | `customFields.<id>`      | No such active field                                                                        |
| `invalid_value`           | `customFields.<id>`      | The value does not match the field type (text up to 500, number, `YYYY-MM-DD`, a choice ID) |
| `not_single_choice`       | `choices`                | Choices sent for a field that is not single choice                                          |
| `unknown_choice`          | `choices.<n>.id`         | A choice ID the field does not have                                                         |
| `invalid_cursor`          | `cursor`                 | A cursor the server did not give                                                            |

**409 reasons:** `CONTACT_CONFLICT_REASONS` (`tag_name_taken`, `custom_field_name_taken`,
`custom_field_limit_reached`, `choice_in_use`, `restore_window_passed`).

**Permissions:**

- Renaming and deleting tags needs `business.settings` (Owner, Admin). Editors can still set a
  contact's tags (and create new tags that way) in PATCH.
- Delete and restore need `contacts.delete`.
- Erase is Owner only and needs a recent sign-in (403 `reauth_required` otherwise: send the member
  through re-login, as for connected accounts).

**Consent:**

- The contact shows the latest record per channel: the one recorded last, not the one created last.
- Recording by hand: `{ channel, status, wording }`. `wording` is required (5–500 characters).
  Source is always `manual` and `ipAddress` is `null`.
- Each record adds a `consent.recorded` timeline event: `{ channel, status, source }`.

**One consent rule for every sender (your broadcasts in week 7, lead replies):**

- Call `consent.filterEligible(contactIds, channel)` from `@marketing-os/gateway` on the server. It
  returns `{ allowed, excluded: [{ contactId, reason }] }`. The reasons are `not_found`, `no_phone`,
  `no_email`, `no_consent` and `withdrawn`.
- A contact is allowed when it is active, has an address for the channel and its latest record is
  `granted`. No record means no consent.
- Never refuse the whole send: send to `allowed` only. Show the counts ("Will be sent to 497
  contacts, 3 left out").
- Register the send as a gateway action with `recipients: { channel, contactIds, withContactIds }`.
  The gateway then does the split for you, and the approval and the job get the allowed contacts
  only. It answers 409 `no_eligible_recipients` (with `excludedByReason` counts) only when nobody is
  allowed.
- Check again in your job, right before sending: consent may be withdrawn while an approval waits.
- `POST …/actions` results may now carry an optional `recipients: { allowed, excluded }` for such
  actions.

**Erase:**

- `POST …/contacts/{id}/erase` answers 202 `{ jobId }`.
- The contact is 404 at once (list, get and restore included). A soft-deleted contact can be erased
  too.
- The job removes the contact, its timeline, consent records and duplicate flags. Activity entries
  stay; they never held personal data.
- Follow the job with `GET …/jobs/{jobId}`.

**Dashboard:** the contact metrics are live:

- `contacts`: active contacts.
- `newLeadsThisMonth`: contacts created this month.
- `customersThisMonth`: contacts who became a customer this month.
- `revenueThisMonth`: those customers' values, in the business currency.
- `hasActivity` is true once there is a contact. The `import_contacts` step is done once the
  business has any contact.

## Day 10 notes for Developer B (chat onboarding and the empty dashboard are live)

The routes in `shared/onboarding.ts` and `shared/dashboard.ts` now work against the real API (PR
`day-10-onboarding`). The contract changes are additive only, so your mocks keep compiling: no
response field was added or made required.

- **New in the contract (optional to use):** `followUpPrompt` on the describing questions,
  `ONBOARDING_ANSWER_ISSUE_CODES` (`invalid_type`, `invalid_option`, `too_many_choices`, `too_long`,
  `invalid_url`, `invalid_phone`; always on path `value`), `ONBOARDING_MAX_SCANS` (3),
  `ONBOARDING_FOLLOW_UP_MIN_WORDS` (6), `ONBOARDING_FOLLOW_UP_TASK`, and `ONBOARDING_STARTER_PACK`
  (server-side fallback; you do not need it).
- **Drive the chat by `currentQuestionId`.** After any answer the server moves to the first
  question neither answered nor skipped. `null` while `in_progress` means: show the summary card,
  then `POST …/finish`.
- **Answers:** any question in `questionOrder` can be answered, not only the current one. Website:
  `https://` is added when missing. Instagram also takes `@name` or `name`. Phone is returned as
  E.164 (`+919840011111`). The saved value in `answers[]` is the normalised one, so show that.
- **Follow-up:** a describing answer under 6 words gets one `followUp` (AI wording, or the
  question's `followUpPrompt` when the AI is down). The same question stays current. Answering
  again replaces the first answer; skip keeps it. Never more than one per question.
- **Skip:** a required question is 409 `question_required`, except to skip its follow-up. Skipping a
  question that already has an answer just moves on and keeps the answer.
- **Back:** clears an open follow-up. Back to Instagram when the website was answered is 409
  `question_not_available`.
- **Finish:** "required" means the Brain field has a value, typed in the chat or confirmed from the
  website card. Missing: 409 `required_missing` with `details.questionIds` in question order.
- **Suggestions:** `GET …/onboarding/suggestions/{questionId}` needs Owner, Admin or Editor (Viewer
  403). A question without suggestions is 400 with issue code `no_suggestions` on `questionId`; an
  unknown question is 404. `from: 'starter_pack'` is normal (AI down, or no OpenAI key locally).
- **Website scan:**
  - There is no push: poll `GET …/onboarding` (or `GET …/onboarding/scan`) every few seconds while
    `scan.state` is `queued` or `running`.
  - Answering the same address again keeps the scan. A new address replaces it, and its card goes
    with it.
  - At most 3 scans per onboarding, new addresses included. A fourth address is saved, but no scan
    starts and `scan` becomes `null`, so the chat says nothing about it.
  - The card's `source` is `{ type: 'website', url }` with the page the item came from.
- **Dashboard steps, in this order:**
  1. `finish_onboarding` (done after finish).
  2. One `answer_question:<id>` per skipped question, done once its Brain field has a value. A
     follow-up skip is not a skipped question.
  3. `confirm_scan`, only after a scan completed; done once confirmed.
  4. `review_brain_drafts`, only while Brain drafts are pending.
  5. `connect_facebook` (`business.owner`; `done: false` until day 13).
  6. `import_contacts`, then `create_first_campaign`.

  `hasActivity` stays `false` and every metric is 0 until contacts land (day 11).

## Day 9 notes for Developer B (storage, website reader, Write with AI, brochures)

- `packages/storage` is implemented (landed day 9, not day 12). You can start the media library's
  server side now: `createUpload` into `media-incoming`, `confirmUpload`, `readHead` (real-type check),
  `copy` to `media`, `publicUrl`, `delete` / `deleteObject`. Details in D20 (day 9 notes) and D22.
- Local: copy the `STORAGE_*` lines from `.env.example` into your `.env`, `pnpm infra:up`, then
  `pnpm storage:setup` once. MinIO runs on `http://localhost:9100`; CORS allows `http://localhost:3000`.
  Local and CI use Chainguard's MinIO build pinned by digest (MinIO's own images left Docker Hub; D20).
- Uploads: `fetch(upload.url, { method: 'PUT', headers: upload.headers, body: file })`. Send exactly
  the given headers; the size is signed, so a different file size or type gets 403 from storage.
- Staging has no R2 yet (Cloudflare account pending): file routes answer 503 there until then.
- The safe website reader (`@marketing-os/core/fetch`) is in. Write with AI and the brochure
  endpoints landed in the day 9 part 2 PR (below). The onboarding scan routes come on day 10.

### Day 9 part 2: Write with AI and brochures are live

The contracts did not change (`shared/brain.ts`, `shared/brain-sources.ts`, `shared/storage.ts`), so
the MSW mocks can be swapped for the real API route by route.

**Write with AI**

- `POST …/brain/fields/{fieldKey}/write` with `{ instruction? }` returns 202 `{ jobId }`. Poll
  `GET …/jobs/{jobId}`. When it is `completed`, `draft` is `{ fieldKey, draftId, value }`, or `null`
  when there was nothing to write ("Add more about your business first"). The draft is also on
  `GET …/brain`.
- 409 `ai_write_in_progress` comes with `details.jobId`: poll that job instead of starting a new one.
  An unknown field is 404. A field without Write with AI is 400 with issue code
  `field_not_ai_writable`.

**Brochures** (routes as in `shared/brain-sources.ts`)

- After `POST …/complete`, **poll the brochure** (`GET …/brain/brochures/{id}`) until `status` is
  `ready` or `failed`. Don't poll `jobId`: it changes from the extraction job to the AI job while the
  status is `extracting`.
- `complete` answers 202 even when the file never arrived. The brochure then comes back `failed` with
  `upload_missing`. Every failure needs a new upload (POST again).
- `foundCount` is 0 until `ready`. `GET …/found-items` before `ready` returns
  `{ groups: [], confirmedAt: null, confirmedBy: null }`.
- Confirm errors:
  - 400 `unknown_item` on `items.N.id`.
  - 400 `field_repeated`: two ticked items for the same field.
  - 400 on `items.N.value.…` for an edit that does not fit.
  - 409 `limit_reached`: too many services, offers or audiences.
  - 409 `invalid_state`: before `ready`.
  - 409 `already_confirmed`.
- In every error, `details.issues[].path` is a dotted string, such as `items.0.value.name` or
  `fields.profile.tagline`. The earlier answers wrote it as a list.
- `source` on each found item is `{ type: 'file', fileName }` (the name the user uploaded).
  `selected` and `currentValue` follow the rules in the contract.
- `DELETE …/brain/brochures/{id}` returns 204 and also deletes the file. An upload that is not
  completed within an hour becomes `failed` / `upload_expired`.
- New activity actions, if the activity screen labels them: `brain.draft_written`,
  `brain.scan_completed`, `brain.scan_failed`, `brain.brochure_added`, `brain.brochure_ready`,
  `brain.brochure_failed`, `brain.brochure_deleted`, `brain.found_items_confirmed`.
- **Local:** brochures need MinIO (`pnpm infra:up`, then `pnpm storage:setup` once, with the
  `STORAGE_*` lines from `.env.example` in `.env`). On staging, file routes answer 503 until R2
  exists.

## brain.md → `shared/brain.ts`, D17

1. Fields are data: `BRAIN_FIELDS` (key `section.name`, type, label, limits, choices) and
   `BRAIN_FIELD_VALUE_SCHEMAS`. Types: text, longText, list, choice, multiChoice, url, phone (E.164),
   email, openingHours, colors, boolean. Sections: `BRAIN_SECTIONS`.
2. Accepted `value` and pending `draft` are separate; each has source/updatedAt/updatedBy (`draft` has
   its own `id`, `instruction`, `createdAt`).
3. Labels and section order are data in the contract.
4. `schemaVersion` (1) is returned; unknown version → show read-only and ask to reload.
5. `website.*` fields are read-only (scan only); PATCH refuses them (`field_read_only`).
6. One `PATCH …/brain` with `{ fields: { key: value | null } }` (only changed fields). Saved as
   accepted, `source: person`.
7. A hand edit discards the field's pending draft.
8. Last write wins per field. Drafts are decided by ID, so a replaced draft is 409 `draft_superseded`.
9. Limits are in the schemas; `VALIDATION_ERROR` `details.issues[].path` = `['fields', '<key>', …]`.
10. `GET/POST …/brain/{services|offers|audiences}`, `PATCH/DELETE …/{id}`, `POST …/{id}/restore`.
    Paginated `{ data, nextCursor }`, oldest first, not inside the Brain.
11. Service: name, description, `price` (Money or null), `priceNote` ("Price on request"). Offer: title,
    description, `startsOn`/`endsOn` (`YYYY-MM-DD`, business timezone, inclusive, nullable).
    Audience: name, description.
12. Whole item is `draft` or `accepted`; editing a draft item accepts it.
13. Soft delete, restore within 30 days.
14. `POST …/brain/drafts/accept` and `/reject`, body `{ all: true }` or
    `{ fieldDrafts?: draftId[], items?: itemId[] }`.
15. Response `{ decidedCount, brain, acceptedItems, rejectedItemIds }`.
16. Idempotency-Key accepted; re-deciding the same way succeeds and changes nothing.
17. Yes, one activity entry per field or item.
18. `GET …/brain/completeness`: required/recommended counts, `percent`, `missingRequired`,
    `missingRecommended`. A field with only a draft counts as missing.
19. Read: any member. PATCH, items, accept/reject: `drafts.write` (Owner, Admin, Editor).
20. Confirmed: 404 for another business, 403 for Viewer, 400, 409, 503.

## brain-ai-and-brochure.md → `shared/brain.ts`, `shared/brain-sources.ts`, `shared/storage.ts`

1. `POST …/brain/fields/{fieldKey}/write` (key like `profile.tagline`), body
   `{ instruction?: ≤200, confirmed? }` → 202 `{ jobId }`.
2. Not on items in V1 (fields only).
3. The job status gains optional `draft: { fieldKey, draftId, value } | null`; `result.text` is
   unchanged. The draft is also on `GET …/brain`.
4. Nothing to write = `completed` with `draft: null` (show "Add more about your business first").
5. One AI write per field at a time (409 `ai_write_in_progress` + `jobId`); a finished write replaces
   the pending draft.
6. Task `brain.write`, light: no notice.
7. Only fields with `aiWritable: true`: no name, links, phone, email, testimonials, brand or scanned
   fields.
8. `drafts.write`.
9. `POST …/brain/brochures` `{ fileName, contentType, sizeBytes }` → 201
   `{ brochure, upload: SignedUpload }` (url, method PUT, headers, expiresAt). No key is ever returned.
10. `BROCHURE_FILE_TYPES` (PDF, DOCX, TXT; 10 MB) is data in the contract.
11. `POST …/brain/brochures/{id}/complete` → 202 brochure with `jobId`.
12. Yes, CORS allows the web app's origins (local, staging, production; previews when we know their
    pattern). Local (MinIO): done on day 9. R2: `infra/r2-cors.json` (staging runbook section 10).
13. Too large or wrong declared type: 400 at step 1 (`sizeBytes`/`contentType`/`fileName` path).
    After upload: `failureReason` `upload_missing`, `wrong_type` (real bytes), `no_text` (scanned PDF),
    `password_protected`, `extraction_failed`, `upload_expired`. All need a new upload. Expired link:
    storage answers 403, so ask for a new link (POST again).
14. `DELETE …/brain/brochures/{id}` cancels or removes (deletes the file); uploads not completed in an
    hour are cleaned up.
15. Same item shape and card, own routes: `GET …/brochures/{id}/found-items`, `POST …/{id}/confirm`.
16. Groups are fixed in the contract (`FOUND_ITEM_GROUPS`, ordered, with labels).
17. `foundItemSchema`: id, group, target (field key or new item kind), label, typed `value` (the
    field's shape, or the item's create body), confidence, source (page URL or file name),
    `currentValue`, `selected`. `foundItemValueSchema(target)` validates edits.
18. Default tick (`selected`): high confidence and empty field only. "Please check" items start unticked.
19. `{ items: [{ id, value? }] }`, ticked only, value only when edited; errors at
    `['items', index, 'value', …]`.
20. Idempotency-Key accepted; a second confirm (new key) is 409 `already_confirmed`.
21. Shown, with `currentValue`, unticked; confirming it overwrites the accepted value.
22. `{ savedFields, savedItems, brain }`.
23. `drafts.write`.

## onboarding-and-dashboard.md → `shared/onboarding.ts`, `shared/dashboard.ts`, D18

1. The list, its order and the budget ranges are approved (Raja, 30 Dec 2026; differences in D18); the question texts and other
   chips are still draft data.
2. Yes: city after industry, "what makes you different" after "what you sell", phone last.
3. Draft wording is in `ONBOARDING_QUESTIONS` and the Brain choice lists; changing it needs no code.
4. `OnboardingQuestion`: id, kind (`plain | url | choice | describing`), prompt, shortLabel,
   brainField, required, multiple, options, maxChoices, maxLength, placeholder, suggestions. Website is
   its own `url` kind.
5. State: status, `questionOrder`, `currentQuestionId`, answers (value, given, answeredAt, answeredBy),
   `skippedQuestionIds`, `progress { done, total }`, `followUp`, `scan`. `total` grows by one when the
   Instagram question is added.
6. Instagram is in `questionOrder` only after the website is skipped.
7. After finish GET still returns the state (`finished`). Redirect Owner/Admin/Editor to the chat
   while `in_progress`; Viewers see the dashboard.
8. `{ questionId, value: string | string[], given }`. The server normalises the URL (adds `https://`).
   Response: the new state.
9. `VALIDATION_ERROR` on `['value']` (`invalid_option`, `invalid_url`, …). An unreachable website is
   reported by the scan, not the answer.
10. Idempotency-Key on answers, skip, back, finish. A second finish returns the same state.
11. 409 `question_required`.
12. `{ questionId }` makes it current, later answers kept; after re-answering, the next unanswered
    question (or the summary).
13. `followUp: { questionId, text }` in the response; same question stays current; the first answer is
    saved; answering again replaces it; skip keeps the first answer.
14. 409 `required_missing` with `details.questionIds`. Scan card confirmation not needed.
15. `drafts.write`; Viewers read-only.
16. `{ questionId, items: string[] (≤4), from: 'ai' | 'starter_pack' }`.
17. Synchronous (a few seconds). No extra UI limit.
18. Confirmed: never `AI_CONFIRM_REQUIRED` or allowance errors (starter pack instead).
19. Answering the website question starts it.
20. `scan` inside GET …/onboarding (`queued | running | completed | failed`); the card from
    GET …/onboarding/scan. No percentage.
21. `WEBSITE_SCAN_FAILURE_REASONS`: unreachable, timeout, blocked_by_robots, address_refused,
    too_large, no_content, scan_failed.
22. `POST …/onboarding/scan/retry` when `canRetry` (at most 3 scans).
23. Yes: a new URL cancels the running scan; the old card disappears.
24. `currentValue` is in each found item.
25. `nextStepSchema`: id, kind, label, description, done, target (route key), questionId, permission.
    Kinds: finish_onboarding, answer_question (one per skipped question), confirm_scan,
    review_brain_drafts, connect_facebook, import_contacts, create_first_campaign.
26. `hasActivity` plus metrics (contacts, newLeadsThisMonth, customersThisMonth, revenueThisMonth,
    adSpendThisMonth): all zero for a new business. Fields are only added later.
27. Viewers read it. Each step carries its `permission`, so hide or disable steps.

## contacts.md → `shared/contacts.ts`, D19

1. `?q&tag&source&leadStatus&city&createdFrom&createdTo&cursor&limit`. Dates are `YYYY-MM-DD` in the
   business timezone, both inclusive. `tag`, `source`, `leadStatus` can repeat (OR); `tag` is the tag ID.
2. Yes, phones typed with spaces or +91 are normalised before matching; `q` ≥ 2 characters.
3. Newest first only.
4. Row: `contactListItemSchema`, with `hasOpenDuplicate`.
5. `GET …/contacts/tags` (paginated, `q` prefix filter, with counts).
6. `manual, import, form, ad_lead, whatsapp, email` (use `whatsapp` where the view model says `chat`).
7. Separate `GET …/contacts/{id}/timeline`, newest first, `{ type, actor, reason, data, occurredAt }`.
   The web builds the sentence from `type` (`CONTACT_TIMELINE_TYPES`); unknown types: generic sentence.
8. Yes, `actor` (user name, AI or system).
9. 404 for both.
10. `{ name?, phone?, email?, city?, tags?, customFields? }`; a phone or an email is required.
11. Yes: `VALIDATION_ERROR`, `details.issues[{ path: ['phone'], code: 'invalid_phone', message }]`.
12. The save response's `hasOpenDuplicate` is already true.
13. Yes, on create.
14. `DELETE …/contacts/{id}` with new permission `contacts.delete` (Owner, Admin);
    `POST …/{id}/restore` within 30 days (same permission).
15. `PUT …/contacts/{id}/lead-status` `{ status, customerValue? }`.
16. Required for customer, refused otherwise; business currency; 0 allowed; cleared when the status
    moves on (the timeline keeps it).
17. Yes, `drafts.write`.
18. The whole tag list in the contact PATCH (`tags: string[]`, ≤20, ≤50 chars, case-insensitive,
    created when new). Rename/delete a tag: `PATCH/DELETE …/contacts/tags/{tagId}` (Owner, Admin).
19. `GET/POST …/contacts/fields`, `PATCH/DELETE …/contacts/fields/{fieldId}` with `business.settings`.
    Delete archives (values kept, hidden). Rename yes; type never changes; choices editable by ID;
    removing a used choice is 409 `choice_in_use`.
20. `customFields: { [fieldId]: value | null }`: text ≤500, number as JSON number, date `YYYY-MM-DD`,
    single choice as the choice ID; `null` clears.
21. Latest per channel on the contact (`consent.whatsapp`, `consent.email`); history at
    `GET …/contacts/{id}/consents`. Shape: status, source, wording, ipAddress, recordedAt, recordedBy.
22. Yes: `POST …/contacts/{id}/consents` `{ channel, status, wording }` (`drafts.write`; wording
    required).
23. `GET …/contacts/duplicates?status=open`: both contacts as list rows, `matchedOn`, dates.
24. `POST …/contacts/duplicates/{id}/dismiss` (`drafts.write`). Stays dismissed for the values that
    matched; a new match on another value creates a new flag.
25. `GET …/contacts/duplicates/count` → `{ open }`.

View-model decisions: all confirmed (labels, "No consent recorded", search on submit, no merge button).

## contacts-import-export.md → `shared/contact-imports.ts`, D19

1. (b) one call: `POST …/contacts/imports` returns `{ import, upload }`; then
   `POST …/imports/{id}/complete` starts the preview job.
2. `.csv` (`text/csv`, or `application/vnd.ms-excel` with a `.csv` name) and `.xlsx`; no `.xls`.
   20 MB checked when signing; 50,000 rows checked in the preview job → `too_many_rows`.
3. Poll `GET …/imports/{id}` every 2 s. Statuses: uploading, reading, preview_ready, importing,
   completed, failed, cancelled. Failure reasons: `CONTACT_IMPORT_FAILURE_REASONS`.
4. Yes: `preview { sheetName, columns { index, header }, rows (≤20), totalRows, fields,
suggestedMapping }`. Empty headers get "Column C". First sheet.
5. In the preview (`fields`), including custom fields as `custom:{fieldId}` and `tags`
   (comma-separated).
6. Same rules enforced (`field_mapped_twice` on `['mapping', i, 'field']`, `identifier_missing`); no
   name column required.
7. WhatsApp and email only.
8. `CONSENT_BASES`: `consented` (needs a note: how and when), `unknown`, and `not_consented` (older imports; the screen shows `IMPORT_CONSENT_OPTIONS`);
   the last two mean no messages. Approved wording since 30 Dec 2026: `IMPORT_CONSENT_OPTIONS` (D19).
9. `POST …/imports/{id}/start` `{ mapping, consent: { whatsapp, email } }`, Idempotency-Key accepted.
10. `drafts.write` (Owner, Admin, Editor).
11. Yes, `counts.processedRows` while importing.
12. `counts { totalRows, processedRows, created, updated, duplicates, failed }`. A row matching one
    existing contact updates it (empty fields filled only, never overwritten).
13. `POST …/imports/{id}/error-report-link` → `{ url, fileName, expiresAt }`, CSV, 15 minutes.
    Show when `hasErrorReport`.
14. Nothing is written for no-consent options.
15. Once per import (start and end) in the activity log; one timeline event per contact.
16. Body = the list's filters as JSON (`contactFiltersSchema`); no kind: "Leads" is the preset
    `LEADS_PRESET` (status new or contacted).
17. `CONTACT_EXPORT_COLUMNS` (English headers) then custom fields; tags and consent included.
18. Poll `GET …/exports/{id}`, then `POST …/exports/{id}/link` → `{ url, fileName, expiresAt }`,
    exactly 15 minutes.
19. A new link can be made while the file exists (24 h, `fileExpiresAt`); after that, a new export
    (409 `export_expired`).
20. New permission `contacts.export` (Owner, Admin), 403 for others, logged with filters and row count.
21. Yes, tab and carriage return too. Only cells that strictly match a plain number
    (`^\d+(\.\d+)?$`) or `^\+\d{6,15}$` are left as they are (`neutraliseCsvCell`); `+1+cmd`,
    `-1+2`, `=1` and `@x` get the apostrophe.
22. 100,000 rows; above → failed `too_many_rows` (narrow the filters).
23. 400 (with paths), 401, 403, 404, 409 `invalid_state`/`export_expired`, 503; a failed job has a
    `failureReason`.
24. Yes, `POST …/imports/{id}/cancel` (optional for the UI).

## r2-storage-conventions.md → `packages/storage`, `shared/storage.ts`, D20, D21, D22

1. New `packages/storage` (A). Interface `Storage`: createUpload, confirmUpload, createDownload,
   publicUrl, head, readHead (first bytes), read, write, copy, delete, deleteObject. Implemented
   on day 9 (`createS3Storage`, `createStorageFromEnv`).
2. Yes: it adds `businesses/{businessId}/` from the context itself and checks every key
   (`assertKeyInBusiness`); another business's key → 404.
3. Presigned PUT with a signed Content-Length (fixed size). R2 has no presigned POST policy.
4. Yes, Content-Type is signed; the real type is checked from the first bytes.
5. Upload and private download links: 15 minutes.
6. Environment only, read only in the package: `STORAGE_ENDPOINT`, `STORAGE_REGION`,
   `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`, `STORAGE_PUBLIC_BUCKET`,
   `STORAGE_PRIVATE_BUCKET`, `STORAGE_PUBLIC_BASE_URL` (in `.env.example` since day 9).
7. One pattern: `businesses/{businessId}/{area}/{objectId}/{name}`. Your layout fits:
   `media/{mediaId}/original.jpg`, `media/{mediaId}/thumb-320.webp`.
8. Agreed: never the user's file name.
9. One pair per environment and client instance (`<instance>-<env>-media-public`,
   `<instance>-<env>-files-private`). Locally: MinIO in `infra/docker-compose.yml` (day 9; Chainguard's MinIO build, D20 notes).
10. Your list is right; A sets it: `infra/r2-cors.json` (day 9).
11. D21: `media.<platform-domain>` in production; the R2 temporary public address on staging until the
    domain exists. A owns it, day 12.
12. Full URLs from the server.
13. Yes: `apps/api/src/modules/media/` is yours (D22); A's registry imports your routes (one line).
14. Yes: `apps/worker/src/jobs/media/`, `jobType` + `defineJob`.
15. `sharp` allowed (allowBuilds with a reason); no `ffmpeg` in V1.
16. Agreed: soft delete at once, objects removed by a scheduled job after 30 days, "delete my data"
    at once.
17. Yes, both buckets, by A's business hard-delete job.

## media-library-proposal.md: review

**Must fix**

1. **Upload to the private bucket first.** Unchecked bytes must not be publicly reachable: upload to
   area `media-incoming` (private); after the real-type check the worker writes the original and
   thumbnails to `media` (public) and deletes the incoming object. A failed check never touches the
   public bucket.
2. **Use the shared shapes:** `upload` is `signedUploadSchema`; build the request with
   `uploadRequestSchema(MEDIA_FILE_TYPES)` (your own `FileTypeRule[]` list in the module contract).
3. **No raw-SQL indexes.** CI runs `prisma migrate diff --exit-code`; indexes Prisma cannot describe
   (the `lower(name)` unique, the GIN on `tags`) show as drift. Store a lower-cased `nameKey` column with
   `@@unique([businessId, nameKey])`, and drop the GIN index for V1 (tag filtering within one business is
   small; `business_id` must stay first, which a plain GIN cannot do). CHECK constraints in the
   migration SQL are fine.
4. **`sizeBytes Int`, not `BigInt`** (200 MB fits; BigInt breaks JSON responses).
5. **Delete permission:** use the new key `media.delete` (Owner, Admin), not `business.settings`.
6. **Strip image metadata** (EXIF, GPS) when writing the public copy: sharp's default output drops it;
   do not call `withMetadata()`.

**Fine as proposed**

Flow and statuses; limits (now D22); routes and the `MediaAsset` shape (with `url`/`thumbnailUrl`
from `storage.publicUrl`, never keys); `Cascade` from `Business` for media tables (content, not
history; objects removed by the hard-delete job); composite key to folders with `Restrict`; tags as a
`text[]` column; one folder level; `createdByUserId` without a foreign key (same as A's tables);
`media.process` with IDs-only payload and 3 retries; clean-up through `scheduleTask` (rule 8);
activity entries; tests list; the back-relations: you add the two lines in `a-business.prisma` in your
media PR, A reviews (D22).

## meta-connect-and-assets.md → `shared/connections.ts`, D23

Contract only (18 Dec, day 10): routes, tables and the Meta connector come on day 13. Build MSW
mocks that parse fixtures with these schemas.

1. `GET …/connections/meta` → `metaConnectionSchema`, any member. Changes are Owner only.
2. Fields: `status`, `reconnectReason`, `missingPermissions`, `portfolio { externalId, name }`,
   `connectedBy` (actor), `connectedAt`, `accessExpiresAt`, `lastCheckedAt`, `disconnectedAt`,
   `disconnectedBy`. There is no Facebook person's name: the token is a system-user token tied to the
   business portfolio (D23), so show the portfolio name.
3. Statuses: `not_connected | active | expiring | needs_reconnect | disconnected`. "Not connected" is
   a status (never 404 or null). Please rename `revoked` → `disconnected`. An expired token is
   `needs_reconnect` with reason `token_expired`.
4. Reasons: `missing_permissions`, `token_expired`, `token_invalid`, `access_removed` (removed on
   Facebook, the deauthorise callback, or portfolio access removed).
5. `POST …/start` (body `{}` or none) → `{ url, expiresAt }`. Use `window.location.assign`, same tab.
6. Yes, `...CONNECTED_ACCOUNT_CHANGE` (Owner + sign-in within 10 minutes). Wrap it in
   `useReverifiedAction`. Reconnect uses the same route.
7. Start doesn't conflict when already connected (reconnect). 503 `meta_not_configured` (no Meta app
   in this environment, true until day 13), 503 `meta_unavailable`, 429 `RATE_LIMITED` (ours).
8. Agreed: one fixed path `/connections/meta/callback`, no business ID. Keep the business ID in
   sessionStorage before `start`. If it is missing on return, show "start again".
9. Body `{ code, state }` to `POST /businesses/{businessId}/connections/meta/complete`. The business
   ID stays in the URL (D5).
10. 200 with the connection. Missing permissions are 200 with `needs_reconnect` +
    `missingPermissions`, not an error.
11. One answer for every state problem: 409 `connect_state_invalid`. Meta refusing the code: 409
    `meta_code_rejected`. Both mean "The connection was not saved, start again". Meta down: 503
    `meta_unavailable`.
12. Yes, complete needs a recent sign-in too (rule 12, no exception). Wrap it in
    `useReverifiedAction`: the role and sign-in checks run before the state is read, so the retry
    reuses the same code and state (valid 10 minutes).
13. Yes, clean the URL. Also keep `Referrer-Policy` strict on that page.
14. No, the API never needs to hear about a cancel; the state simply expires. Not showing
    `error_description` is right.
15. `DELETE …/connections/meta` (Owner + recent sign-in) → 200 with the connection, status
    `disconnected`. It clears the assets and the selection. A second DELETE returns the same.
16. Correct, with one change: running campaigns **keep running and spending on Facebook**. Say
    "pause them in Ads Manager first" rather than "stops managing ads" alone.
17. `GET …/connections/meta/assets` → `{ syncedAt, syncing, assets[] }`. Kinds: `ad_account`,
    `page`, `instagram_account`, `pixel`. The business portfolio is on the connection, not an asset.
    Each asset has `id` (ours, used for selection), `externalId` (Meta's, no `act_`), `name`,
    `selected`, `usable`, `problems[]` (block), `warnings[]` (shown, still selectable). Ad account
    fields: `accountStatus`, `currency`, `timezone`, `hasPaymentMethod` (nullable), `pixelExternalIds`.
    Page: `instagramAccountExternalId`. Instagram: `username`, `pageExternalId`. Pixel: `lastEventAt`,
    `adAccountExternalIds`. Build the detail line in the web app from these fields.
18. The whole list, not paginated; search and filter in the browser.
19. Yes, Marketing OS keeps its own selection: at most 1 ad account, 1 Pixel, 10 Pages and
    10 Instagram accounts (`META_ASSET_SELECTION_LIMITS`). Ad account and Pixel are single choice.
20. `PUT …/connections/meta/assets/selection` `{ assetIds: uuid[] }` (the full new selection), Owner +
    recent sign-in, idempotent by nature (no key needed). It returns the asset list. 400 issue codes:
    `unknown_asset` / `asset_not_usable` on `assetIds.N`, `too_many_selected` on `assetIds`. 409
    `connection_not_active`.
21. GET reads our copy (`syncedAt`). It is synced on complete, daily and by
    `POST …/assets/refresh` (Owner, Admin) → 202 `{ jobId }`. Show "Last synced …" and a refresh
    button.
22. The asset list never answers 403 for Meta reasons. A kind without its permission comes back
    empty (or with `permission_missing`), and the connection is `needs_reconnect`.
23. From week 3, on routes that call Meta: 409 `meta_reconnect_required` (token expired, reconnect),
    503 `meta_rate_limited` with `Retry-After` (back off), and 409 `meta_permission_missing` with
    `details.missingPermissions`.
24. Yes: start, complete and refresh are rate-limited by user and by IP (429 `RATE_LIMITED` with
    `Retry-After`).
25. Still with Raja. `META_PERMISSIONS` in the contract is the list to label (8 names, same as your
    map). `instagram_basic` may be added (D23 open point 4).
26. Still with Raja and the legal adviser. The data-deletion status page is yours, at
    `/meta/data-deletion?code=…`. It calls public `GET /api/v1/connections/meta/data-deletion/{code}`
    → `{ status: received | in_progress | completed, receivedAt, completedAt }`.
