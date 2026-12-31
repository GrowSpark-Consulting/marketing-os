# Security audit, Week 10

31 Dec 2026, by Developer A, on `main` at 3d0b24c. For both developers and whoever reviews the go-live. A review of the code
with the automatic tests named here; not a penetration test, and nothing was checked on a deployed API, because there is
none yet.

## Result

No route gives one business's data to another, and none is open that should not be. Seven weaknesses were found and
fixed. Two of them put customers' data where it must not be: into the logs and Sentry.

| #   | Severity | Found                                                                                                                                                                                  | Fixed by                                                                                                                             | Test                                                               |
| --- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| F1  | High     | **A database error could write a customer's name, phone and email into the logs and Sentry.** PostgreSQL quotes the whole row it refuses; Prisma prints the arguments of a wrong query | The short error format in `packages/db`; the log and Sentry scrubber takes out quoted rows, values and arguments                     | `packages/gateway/src/customer-data-in-errors.integration.test.ts` |
| F2  | High     | **OpenAI's error text reached the logs and Sentry** as the `cause` of our error. It can quote the prompt                                                                               | Only the HTTP status, OpenAI's short code and its request ID are kept                                                                | `packages/ai/src/provider-text.test.ts`                            |
| F3  | Medium   | **The limit per IP address could be avoided:** a broken or too large body was refused before it was counted, so anybody could send megabytes without end                               | The limit runs before a body is read. The two signed addresses must read the body first; there a body that cannot be read is counted | `apps/api/src/security.integration.test.ts`                        |
| F4  | Medium   | Creating businesses had only the general limit, and every business gets AI credits that we pay for                                                                                     | 20 an hour per person, 60 per IP address                                                                                             | same                                                               |
| F5  | Low      | Contact imports, exports and the files of one person had only the general limit. Each writes a file                                                                                    | 60 an hour per person, 180 per IP address, all four together                                                                         | same                                                               |
| F6  | Low      | Creating a custom field did not take an `Idempotency-Key`, unlike every other create of ours                                                                                           | It does now                                                                                                                          | `apps/api/src/routes/contacts.integration.test.ts`                 |
| F7  | Low      | A person who was erased could come back: Meta still has the lead, and the next check read it again                                                                                     | See [week-10-summary.md](../week-10-summary.md), group 2                                                                             | `apps/api/src/routes/meta-leads.integration.test.ts`               |

### Open

| #   | Severity | What                                                                                                                                                                                                                                                                                                                   | Who                                |
| --- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| O1  | Medium   | Developer B's S8: an Editor can **retry** a campaign after an Owner cancelled its planned start, and it is planned again without a new approval. ("Pause all" is solved since day 21.) D29 lets Editors retry, so this is a decision, not a bug. Recommended: after a cancelled start only an Owner or Admin may retry | Raja decides, Dev A changes it     |
| O2  | Low      | Two findings of `pnpm audit` are left, one moderate and one low, both in `glob` 14. Only Sentry's build tools use it and it never runs in our services; the fix is a new major version that Sentry has to take                                                                                                         | Dev A, with the next Sentry update |
| O3  | Low      | `createMediaFolder` takes no `Idempotency-Key`                                                                                                                                                                                                                                                                         | Dev B                              |

## How each point was checked

| Point                        | How                                                                                                                                                                                                                                                                          |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in, role, business, 404 | `business-routes.isolation.test.ts` walks every route of the registry: no sign-in 401; no member, unknown or malformed business 404; a row of another business 404 and unchanged. A route outside the registry, or an ID without a row of the other business, fails the test |
| Owner-only routes            | The router refuses to start when a `business.owner` route has no recent sign-in                                                                                                                                                                                              |
| Input                        | Every body and query goes through `parseInput` with a Zod schema; IDs in a path are checked as UUIDs                                                                                                                                                                         |
| Answers                      | Every handler answers through `sendJson` with a strict schema (an extra field is a 500 in the tests, so it is found) or 204                                                                                                                                                  |
| Stored tokens                | `secrets.routes.integration.test.ts`, new: a business gets one token of each of the five kinds, then **every GET route** is read as its Owner. The emails, the log at its lowest level and the error reports are searched too. A new route is covered by itself              |
| Tokens in errors             | `secrets.leak.integration.test.ts` does it for every kind now, and for the OpenAI key; a new kind does not compile without a test token                                                                                                                                      |
| Exports                      | A contact export and the file of one person are made of contact fields only; the `secrets` table cannot be read with the business's database client, and only `packages/vault` may import the one that can (ESLint and a guard test)                                         |
| Secrets in the repository    | gitleaks over all 307 commits: nothing. CI runs it on every pull request                                                                                                                                                                                                     |
| Packages                     | `pnpm audit`: 6 findings before, 2 after (O2), none high. The `mysql2` override is still needed: the newest Prisma 7 pins the version with the flaw. We never use it, and it leaves with Prisma 8                                                                            |

## Addresses that need no sign-in

| Address                                      | Who calls it    | Proof                                              | Body limit | Limit                                | The same call twice                                       |
| -------------------------------------------- | --------------- | -------------------------------------------------- | ---------- | ------------------------------------ | --------------------------------------------------------- |
| `GET /health`, `GET /ready`                  | Render          | none, says only "ok" or "error"                    | –          | none, on purpose                     | reads only                                                |
| `GET /webhooks/meta`                         | Meta, once      | verify token, compared in constant time            | –          | per IP                               | reads only                                                |
| `POST /webhooks/meta`                        | Meta            | HMAC-SHA256 of the raw body with the app secret    | 1 MB       | per IP unless the signature is valid | stored once per Page and lead; repeats are ignored        |
| `POST /connections/meta/deauthorize`         | Meta            | signed request (HMAC-SHA256)                       | 16 KB      | per IP                               | the same request gives the same code and does nothing new |
| `POST /connections/meta/data-deletion`       | Meta            | signed request (HMAC-SHA256)                       | 16 KB      | per IP                               | the same                                                  |
| `GET /connections/meta/data-deletion/{code}` | the person      | the random code; shows a status and dates only     | –          | per IP                               | reads only                                                |
| `POST /forwarder/…` (4)                      | our deployments | HMAC with one secret per deployment, 5 minutes     | 256 KB     | per IP unless the signature is valid | each call's one-time number is kept; a repeat is 401      |
| `GET /openapi.json`, `GET /docs`             | developers      | none; **not in production**                        | –          | per IP                               | reads only                                                |
| Website forms                                | visitors        | Dev B's sites module; no API of ours is open to it | –          | theirs                               | D33: a submission has one lead                            |

`GET /me`, `POST /businesses` and `POST /invitations/accept` need a sign-in but no business.

## Every business route

Made from the route registry on 31 Dec 2026: 185 routes, all below `/api/v1/businesses/{businessId}`. Every one needs a sign-in and membership and
answers 404 otherwise; every one has the general limits (300 a minute per person, 600 per IP address). "Limit" names an
extra rule of `apps/api/src/auth/rate-limit.ts`. "Key": takes an `Idempotency-Key`. A `no` is a call that can be repeated
without harm: it changes a state that is then already so, makes a link, or starts a job that runs once at a time (O3 is the
exception).

| Route                                                        | Permission                      | Input checked | Answer      | Limit             | Key | Owner |
| ------------------------------------------------------------ | ------------------------------- | ------------- | ----------- | ----------------- | --- | ----- |
| `GET /`                                                      | business.read                   | none          | 200, schema | general           |     | A     |
| `PATCH /`                                                    | business.settings               | body          | 200, schema | general           |     | A     |
| `GET /deletion`                                              | business.read                   | none          | 200, schema | general           |     | A     |
| `POST /deletion`                                             | business.owner + recent sign-in | none          | 202, schema | general           | yes | A     |
| `POST /deletion/cancel`                                      | business.owner + recent sign-in | none          | 200, schema | general           | no  | A     |
| `GET /members`                                               | business.read                   | query         | 200, schema | general           |     | A     |
| `PATCH /members/:memberId`                                   | members.manage                  | body, ID      | 200, schema | general           |     | A     |
| `DELETE /members/:memberId`                                  | members.manage                  | ID            | 204, empty  | general           |     | A     |
| `POST /invitations`                                          | members.manage                  | body          | 201, schema | invitationCreate  | yes | A     |
| `GET /invitations`                                           | business.read                   | query         | 200, schema | general           |     | A     |
| `DELETE /invitations/:invitationId`                          | members.manage                  | ID            | 204, empty  | general           |     | A     |
| `GET /autonomy`                                              | business.read                   | none          | 200, schema | general           |     | A     |
| `PATCH /autonomy`                                            | business.settings               | body          | 200, schema | general           |     | A     |
| `GET /lead-response/settings`                                | business.read                   | none          | 200, schema | general           |     | A     |
| `PATCH /lead-response/settings`                              | business.settings               | body          | 200, schema | general           |     | A     |
| `GET /ai/usage`                                              | business.read                   | none          | 200, schema | general           |     | A     |
| `POST /ai/estimate`                                          | business.read                   | body          | 200, schema | general           | no  | A     |
| `GET /ai/pause`                                              | business.read                   | none          | 200, schema | general           |     | A     |
| `PUT /ai/pause`                                              | ai.pause                        | body          | 200, schema | general           |     | A     |
| `GET /ai/reminders`                                          | business.read                   | none          | 200, schema | general           |     | A     |
| `PUT /ai/reminders/:task`                                    | drafts.write                    | ID            | 204, empty  | general           |     | A     |
| `DELETE /ai/reminders/:task`                                 | drafts.write                    | ID            | 204, empty  | general           |     | A     |
| `POST /ai/test`                                              | business.settings               | body          | 202, schema | general           | yes | A     |
| `GET /jobs/:jobId`                                           | business.read                   | ID            | 200, schema | general           |     | A     |
| `GET /activity`                                              | business.read                   | query         | 200, schema | general           |     | A     |
| `POST /actions`                                              | drafts.write                    | body          | 202, schema | general           | yes | A     |
| `GET /approvals`                                             | business.read                   | query         | 200, schema | general           |     | A     |
| `GET /approvals/:approvalId`                                 | business.read                   | ID            | 200, schema | general           |     | A     |
| `POST /approvals/:approvalId/approve`                        | approvals.decide                | body, ID      | 200, schema | general           | yes | A     |
| `POST /approvals/:approvalId/reject`                         | approvals.decide                | body, ID      | 200, schema | general           | yes | A     |
| `POST /approvals/:approvalId/cancel`                         | drafts.write                    | ID            | 200, schema | general           | yes | A     |
| `GET /notifications`                                         | business.read                   | query         | 200, schema | general           |     | A     |
| `GET /notifications/unread-count`                            | business.read                   | none          | 200, schema | general           |     | A     |
| `GET /notifications/preferences`                             | business.read                   | none          | 200, schema | general           |     | A     |
| `PATCH /notifications/preferences`                           | business.read                   | body          | 200, schema | general           |     | A     |
| `POST /notifications/read-all`                               | business.read                   | none          | 204, empty  | general           | no  | A     |
| `POST /notifications/:notificationId/read`                   | business.read                   | ID            | 204, empty  | general           | no  | A     |
| `GET /brain`                                                 | business.read                   | none          | 200, schema | general           |     | A     |
| `PATCH /brain`                                               | drafts.write                    | body          | 200, schema | general           |     | A     |
| `GET /brain/completeness`                                    | business.read                   | none          | 200, schema | general           |     | A     |
| `POST /brain/drafts/accept`                                  | drafts.write                    | body          | 200, schema | general           | yes | A     |
| `POST /brain/drafts/reject`                                  | drafts.write                    | body          | 200, schema | general           | yes | A     |
| `POST /brain/fields/:fieldKey/write`                         | drafts.write                    | body, ID      | 202, schema | general           | yes | A     |
| `GET /brain/services`                                        | business.read                   | query         | 200, schema | general           |     | A     |
| `POST /brain/services`                                       | drafts.write                    | body          | 201, schema | general           | yes | A     |
| `PATCH /brain/services/:serviceId`                           | drafts.write                    | body, ID      | 200, schema | general           |     | A     |
| `DELETE /brain/services/:serviceId`                          | drafts.write                    | ID            | 204, empty  | general           |     | A     |
| `POST /brain/services/:serviceId/restore`                    | drafts.write                    | ID            | 200, schema | general           | no  | A     |
| `GET /brain/offers`                                          | business.read                   | query         | 200, schema | general           |     | A     |
| `POST /brain/offers`                                         | drafts.write                    | body          | 201, schema | general           | yes | A     |
| `PATCH /brain/offers/:offerId`                               | drafts.write                    | body, ID      | 200, schema | general           |     | A     |
| `DELETE /brain/offers/:offerId`                              | drafts.write                    | ID            | 204, empty  | general           |     | A     |
| `POST /brain/offers/:offerId/restore`                        | drafts.write                    | ID            | 200, schema | general           | no  | A     |
| `GET /brain/audiences`                                       | business.read                   | query         | 200, schema | general           |     | A     |
| `POST /brain/audiences`                                      | drafts.write                    | body          | 201, schema | general           | yes | A     |
| `PATCH /brain/audiences/:audienceId`                         | drafts.write                    | body, ID      | 200, schema | general           |     | A     |
| `DELETE /brain/audiences/:audienceId`                        | drafts.write                    | ID            | 204, empty  | general           |     | A     |
| `POST /brain/audiences/:audienceId/restore`                  | drafts.write                    | ID            | 200, schema | general           | no  | A     |
| `POST /brain/brochures`                                      | drafts.write                    | body          | 201, schema | general           | yes | A     |
| `POST /brain/brochures/:brochureId/complete`                 | drafts.write                    | ID            | 202, schema | general           | no  | A     |
| `GET /brain/brochures/:brochureId`                           | business.read                   | ID            | 200, schema | general           |     | A     |
| `GET /brain/brochures/:brochureId/found-items`               | business.read                   | ID            | 200, schema | general           |     | A     |
| `POST /brain/brochures/:brochureId/confirm`                  | drafts.write                    | body, ID      | 200, schema | general           | yes | A     |
| `DELETE /brain/brochures/:brochureId`                        | drafts.write                    | ID            | 204, empty  | general           |     | A     |
| `GET /onboarding`                                            | business.read                   | none          | 200, schema | general           |     | A     |
| `POST /onboarding/answers`                                   | drafts.write                    | body          | 200, schema | general           | yes | A     |
| `POST /onboarding/skip`                                      | drafts.write                    | body          | 200, schema | general           | yes | A     |
| `POST /onboarding/back`                                      | drafts.write                    | body          | 200, schema | general           | yes | A     |
| `GET /onboarding/suggestions/:questionId`                    | drafts.write                    | ID            | 200, schema | general           |     | A     |
| `GET /onboarding/suggested-choice/:questionId`               | drafts.write                    | ID            | 200, schema | general           |     | A     |
| `POST /onboarding/answers/:questionId/write`                 | drafts.write                    | body, ID      | 200, schema | general           | yes | A     |
| `POST /onboarding/finish`                                    | drafts.write                    | none          | 200, schema | general           | yes | A     |
| `GET /onboarding/scan`                                       | business.read                   | none          | 200, schema | general           |     | A     |
| `POST /onboarding/scan/confirm`                              | drafts.write                    | body          | 200, schema | general           | yes | A     |
| `POST /onboarding/scan/retry`                                | drafts.write                    | none          | 202, schema | general           | yes | A     |
| `GET /dashboard/summary`                                     | business.read                   | none          | 200, schema | general           |     | A     |
| `GET /dashboard`                                             | business.read                   | query         | 200, schema | general           |     | A     |
| `GET /dashboard/actions`                                     | business.read                   | none          | 200, schema | general           |     | A     |
| `POST /dashboard/explain`                                    | drafts.write                    | body          | 200, schema | general           | yes | A     |
| `GET /contacts`                                              | business.read                   | query         | 200, schema | general           |     | A     |
| `POST /contacts`                                             | drafts.write                    | body          | 201, schema | general           | yes | A     |
| `GET /contacts/segments`                                     | business.read                   | query         | 200, schema | general           |     | A     |
| `POST /contacts/segments`                                    | drafts.write                    | body          | 201, schema | general           | yes | A     |
| `POST /contacts/segments/preview`                            | business.read                   | body          | 200, schema | general           | no  | A     |
| `GET /contacts/segments/:segmentId`                          | business.read                   | ID            | 200, schema | general           |     | A     |
| `PATCH /contacts/segments/:segmentId`                        | drafts.write                    | body, ID      | 200, schema | general           |     | A     |
| `DELETE /contacts/segments/:segmentId`                       | drafts.write                    | ID            | 204, empty  | general           |     | A     |
| `GET /contacts/segments/:segmentId/count`                    | business.read                   | query, ID     | 200, schema | general           |     | A     |
| `GET /contacts/segments/:segmentId/contacts`                 | business.read                   | query, ID     | 200, schema | general           |     | A     |
| `GET /contacts/tags`                                         | business.read                   | query         | 200, schema | general           |     | A     |
| `PATCH /contacts/tags/:tagId`                                | business.settings               | body, ID      | 200, schema | general           |     | A     |
| `DELETE /contacts/tags/:tagId`                               | business.settings               | ID            | 204, empty  | general           |     | A     |
| `GET /contacts/fields`                                       | business.read                   | none          | 200, schema | general           |     | A     |
| `POST /contacts/fields`                                      | business.settings               | body          | 201, schema | general           | yes | A     |
| `PATCH /contacts/fields/:fieldId`                            | business.settings               | body, ID      | 200, schema | general           |     | A     |
| `DELETE /contacts/fields/:fieldId`                           | business.settings               | ID            | 204, empty  | general           |     | A     |
| `GET /contacts/duplicates`                                   | business.read                   | query         | 200, schema | general           |     | A     |
| `GET /contacts/duplicates/count`                             | business.read                   | none          | 200, schema | general           |     | A     |
| `POST /contacts/duplicates/:duplicateId/dismiss`             | drafts.write                    | ID            | 200, schema | general           | yes | A     |
| `POST /contacts/imports`                                     | drafts.write                    | body          | 201, schema | contactFiles      | yes | A     |
| `GET /contacts/imports`                                      | business.read                   | query         | 200, schema | general           |     | A     |
| `GET /contacts/imports/:importId`                            | business.read                   | ID            | 200, schema | general           |     | A     |
| `POST /contacts/imports/:importId/complete`                  | drafts.write                    | ID            | 202, schema | general           | yes | A     |
| `POST /contacts/imports/:importId/start`                     | drafts.write                    | body, ID      | 202, schema | general           | yes | A     |
| `POST /contacts/imports/:importId/cancel`                    | drafts.write                    | ID            | 200, schema | general           | yes | A     |
| `POST /contacts/imports/:importId/error-report-link`         | drafts.write                    | ID            | 200, schema | general           | no  | A     |
| `POST /contacts/exports`                                     | contacts.export                 | body          | 202, schema | contactFiles      | yes | A     |
| `GET /contacts/exports`                                      | contacts.export                 | query         | 200, schema | general           |     | A     |
| `GET /contacts/exports/:exportId`                            | contacts.export                 | ID            | 200, schema | general           |     | A     |
| `POST /contacts/exports/:exportId/link`                      | contacts.export                 | ID            | 200, schema | general           | no  | A     |
| `GET /contacts/consent-audit`                                | contacts.export                 | none          | 200, schema | general           |     | A     |
| `GET /contacts/:contactId`                                   | business.read                   | ID            | 200, schema | general           |     | A     |
| `PATCH /contacts/:contactId`                                 | drafts.write                    | body, ID      | 200, schema | general           |     | A     |
| `DELETE /contacts/:contactId`                                | contacts.delete                 | ID            | 204, empty  | general           |     | A     |
| `POST /contacts/:contactId/restore`                          | contacts.delete                 | ID            | 200, schema | general           | yes | A     |
| `PUT /contacts/:contactId/lead-status`                       | drafts.write                    | body, ID      | 200, schema | general           |     | A     |
| `GET /contacts/:contactId/timeline`                          | business.read                   | query, ID     | 200, schema | general           |     | A     |
| `POST /contacts/:contactId/notes`                            | drafts.write                    | body, ID      | 201, schema | general           | yes | A     |
| `GET /contacts/:contactId/consents`                          | business.read                   | query, ID     | 200, schema | general           |     | A     |
| `POST /contacts/:contactId/consents`                         | drafts.write                    | body, ID      | 201, schema | general           | yes | A     |
| `POST /contacts/:contactId/export`                           | contacts.export                 | ID            | 200, schema | contactFiles      | no  | A     |
| `POST /contacts/:contactId/consents/export`                  | contacts.export                 | ID            | 200, schema | contactFiles      | no  | A     |
| `POST /contacts/:contactId/erase`                            | business.owner + recent sign-in | ID            | 202, schema | general           | yes | A     |
| `POST /media/uploads`                                        | drafts.write                    | body          | 201, schema | general           | yes | B     |
| `GET /media/tags`                                            | business.read                   | none          | 200, schema | general           |     | B     |
| `GET /media/folders`                                         | business.read                   | none          | 200, schema | general           |     | B     |
| `POST /media/folders`                                        | drafts.write                    | body          | 201, schema | general           | no  | B     |
| `GET /media`                                                 | business.read                   | query         | 200, schema | general           |     | B     |
| `POST /media/:mediaId/complete`                              | drafts.write                    | ID            | 200, schema | general           | no  | B     |
| `GET /media/:mediaId`                                        | business.read                   | ID            | 200, schema | general           |     | B     |
| `PATCH /media/:mediaId`                                      | drafts.write                    | body, ID      | 200, schema | general           |     | B     |
| `DELETE /media/:mediaId`                                     | media.delete                    | ID            | 204, empty  | general           |     | B     |
| `GET /connections/meta`                                      | business.read                   | none          | 200, schema | general           |     | A     |
| `POST /connections/meta/start`                               | business.owner + recent sign-in | body          | 200, schema | metaConnect       | no  | A     |
| `POST /connections/meta/complete`                            | business.owner + recent sign-in | body          | 200, schema | metaConnect       | no  | A     |
| `DELETE /connections/meta`                                   | business.owner + recent sign-in | none          | 200, schema | general           |     | A     |
| `GET /connections/meta/assets`                               | business.read                   | none          | 200, schema | general           |     | A     |
| `PUT /connections/meta/assets/selection`                     | business.owner + recent sign-in | body          | 200, schema | general           |     | A     |
| `POST /connections/meta/assets/refresh`                      | business.settings               | none          | 202, schema | metaRefresh       | no  | A     |
| `GET /connections/meta/defaults`                             | business.read                   | none          | 200, schema | general           |     | A     |
| `PUT /connections/meta/defaults`                             | business.settings               | body          | 200, schema | general           |     | A     |
| `GET /connections/meta/ad-accounts/:adAccountId/spend-limit` | business.read                   | ID            | 200, schema | general           |     | A     |
| `PUT /connections/meta/ad-accounts/:adAccountId/spend-limit` | business.settings               | body, ID      | 200, schema | general           |     | A     |
| `POST /connections/meta/pages/:assetId/lead-webhook`         | business.settings               | body, ID      | 200, schema | metaLeadForms     | no  | A     |
| `DELETE /connections/meta/pages/:assetId/lead-webhook`       | business.settings               | ID            | 200, schema | general           |     | A     |
| `GET /lead-forms`                                            | business.read                   | query         | 200, schema | general           |     | A     |
| `POST /lead-forms`                                           | drafts.write                    | body          | 201, schema | metaLeadForms     | yes | A     |
| `POST /lead-forms/refresh`                                   | drafts.write                    | body          | 200, schema | metaLeadForms     | no  | A     |
| `GET /lead-forms/:formId`                                    | business.read                   | ID            | 200, schema | general           |     | A     |
| `GET /leads`                                                 | business.read                   | query         | 200, schema | general           |     | A     |
| `GET /leads/:leadId`                                         | business.read                   | ID            | 200, schema | general           |     | A     |
| `GET /campaign-drafts`                                       | business.read                   | query         | 200, schema | general           |     | A     |
| `POST /campaign-drafts`                                      | drafts.write                    | body          | 201, schema | general           | yes | A     |
| `GET /campaign-drafts/:draftId`                              | business.read                   | ID            | 200, schema | general           |     | A     |
| `PATCH /campaign-drafts/:draftId/steps/:step`                | drafts.write                    | body, ID      | 200, schema | campaignDraftSave |     | A     |
| `DELETE /campaign-drafts/:draftId`                           | drafts.write                    | ID            | 204, empty  | general           |     | A     |
| `GET /campaign-drafts/:draftId/targeting/locations`          | drafts.write                    | query, ID     | 200, schema | metaTargeting     |     | A     |
| `GET /campaign-drafts/:draftId/targeting/interests`          | drafts.write                    | query, ID     | 200, schema | metaTargeting     |     | A     |
| `GET /campaign-drafts/:draftId/targeting/saved-audiences`    | drafts.write                    | ID            | 200, schema | metaTargeting     |     | A     |
| `GET /campaign-drafts/:draftId/audience-estimate`            | drafts.write                    | ID            | 200, schema | metaTargeting     |     | A     |
| `POST /campaign-drafts/:draftId/checklist`                   | drafts.write                    | ID            | 200, schema | campaignDraftSave | no  | A     |
| `GET /campaign-drafts/:draftId/video-thumbnails`             | drafts.write                    | ID            | 200, schema | metaTargeting     |     | A     |
| `POST /campaign-drafts/:draftId/ad-copy`                     | drafts.write                    | body, ID      | 200, schema | general           | yes | A     |
| `POST /campaign-drafts/:draftId/audience-suggestions`        | drafts.write                    | ID            | 200, schema | metaTargeting     | yes | A     |
| `POST /campaign-drafts/:draftId/policy-check`                | drafts.write                    | ID            | 200, schema | general           | yes | A     |
| `POST /campaign-drafts/:draftId/submit`                      | drafts.write                    | body, ID      | 202, schema | campaignPublish   | yes | A     |
| `GET /campaigns`                                             | business.read                   | query         | 200, schema | general           |     | A     |
| `GET /campaigns/:campaignId`                                 | business.read                   | query, ID     | 200, schema | general           |     | A     |
| `POST /campaigns/:campaignId/retry`                          | drafts.write                    | ID            | 202, schema | campaignPublish   | yes | A     |
| `POST /campaigns/:campaignId/delete-created`                 | drafts.write                    | ID            | 202, schema | campaignPublish   | yes | A     |
| `POST /campaigns/:campaignId/recheck-payment`                | drafts.write                    | ID            | 200, schema | campaignPublish   | no  | A     |
| `POST /campaigns/:campaignId/pause`                          | drafts.write                    | ID            | 202, schema | campaignPause     | yes | A     |
| `POST /campaigns/:campaignId/resume`                         | drafts.write                    | ID            | 202, schema | campaignPublish   | yes | A     |
| `PUT /campaigns/:campaignId/budget`                          | drafts.write                    | body, ID      | 202, schema | campaignPublish   | yes | A     |
| `POST /campaigns/pause-all`                                  | approvals.decide                | body          | 202, schema | campaignPause     | yes | A     |
| `GET /meta/dashboard`                                        | business.read                   | query         | 200, schema | general           |     | A     |
| `POST /meta/dashboard/explain`                               | drafts.write                    | body          | 200, schema | general           | yes | A     |
| `GET /scheduled-tasks`                                       | business.read                   | query         | 200, schema | general           |     | A     |
| `GET /scheduled-tasks/:taskId`                               | business.read                   | ID            | 200, schema | general           |     | A     |
| `POST /scheduled-tasks/:taskId/pause`                        | drafts.write                    | ID            | 200, schema | general           | yes | A     |
| `POST /scheduled-tasks/:taskId/resume`                       | drafts.write                    | ID            | 200, schema | general           | yes | A     |
| `POST /scheduled-tasks/:taskId/reschedule`                   | drafts.write                    | body, ID      | 200, schema | general           | yes | A     |
| `POST /scheduled-tasks/:taskId/cancel`                       | drafts.write                    | ID            | 200, schema | general           | yes | A     |
| `POST /scheduled-tasks/:taskId/run-now`                      | drafts.write                    | ID            | 200, schema | general           | yes | A     |
| `POST /scheduled-tasks/:taskId/retry`                        | drafts.write                    | ID            | 200, schema | general           | yes | A     |
