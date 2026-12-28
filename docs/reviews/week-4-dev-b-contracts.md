# Review of Developer B's Week 4 contracts (Developer A, 28 Dec 2026, day 23)

**The contracts asked about do not exist yet.** Checked on 28 Dec 2026 on `main` (617daeb), on every `dev-b/*` branch and in all
pull requests (none is open): there is no website, section, publish, domain or form contract, no `b-website.prisma`, and no
`apps/sites`. `packages/contracts/src/modules/` holds only `media`. Nothing below says that something is wrong in them.

What this review therefore holds:

1. A review of the one file of the website work that is on `main`: `apps/api/src/modules/forms/campaign-tags.ts` (#73).
2. For each contract still to come: what it needs before it can merge (**blocking**), and what we suggest.
   The file names are proposals. When the contracts are up, I review them against this list.

## 1. `apps/api/src/modules/forms/campaign-tags.ts` (#73)

No blocking problem.

| Check               | Result                                                                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Tenant safety       | Good. Every read goes through `ctx.db`. An unknown ID and another business's ID both give `null`, without a hint. Tested with two businesses |
| Input from visitors | Good. Bounded length, UUID v7 only, never throws. Tags that disagree give no campaign rather than a wrong one                                |

**Suggestion 1: let the shared service do this.** `contacts.fromWebsiteForm` finds the campaign itself, by the same rules, and stores
it with the lead in one transaction. Fix: send it the `utm` values and do not call `findCampaignSource` in the form endpoint. If
nothing else uses the file on day 27, delete it with its tests, so the rules live in one place.

**Suggestion 2: read the tags on the server.** Fix: take them from the page address your form sends, keep only the path as
`pagePath`, and pass on the five `utm_*` values as text. Do not store the full address: it can hold personal data.

## 2. Website, pages and sections

Proposed files: `packages/contracts/src/modules/website/sites.ts`, `pages.ts`, `sections.ts`; `packages/db/prisma/schema/b-website.prisma`;
`apps/api/src/modules/website/`.

### Blocking

| #   | Needed                                                                                                                                    | Where                  | Plain fix                                                                                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1  | Every table has `business_id` first in its indexes; keys between them are `(business_id, parent_id)`; every relation names its `onDelete` | `b-website.prisma`     | Copy the pattern of `a-meta-leads.prisma`: `@@unique([businessId, id])` on the parent, composite key on the child, `Restrict` for `site_versions` (history), never `SetNull`                                              |
| W2  | One response format                                                                                                                       | `sites.ts`, `pages.ts` | `apiListSchema(...)` for lists (`{ data, nextCursor }`), the object itself for one item, no `success`, dates in UTC, errors as `{ error: { code, message, details } }`                                                    |
| W3  | No raw HTML anywhere: not in a section, a title, an SEO field or a "custom code" field                                                    | `sections.ts`          | Rich text is a tree of allowed nodes (paragraph, heading, list, bold, italic, link) as a Zod `discriminatedUnion` of `strictObject`s, with a limit on depth and length. The renderer never uses `dangerouslySetInnerHTML` |
| W4  | Links are only `http:`, `https:`, `mailto:`, `tel:` or a path on the same site                                                            | `sections.ts`          | One shared link schema that parses with `new URL` and compares `protocol` with the list. Not a check for the text `javascript:`; that one can be hidden with tabs and capitals                                            |
| W5  | Pictures are media library IDs, never addresses                                                                                           | `sections.ts`          | `mediaId: z.uuid()`; on save, look the IDs up with `ctx.db` so another business's picture is a validation error                                                                                                           |
| W6  | One strict schema per section type, each with its version                                                                                 | `sections.ts`          | `z.strictObject({ type: z.literal('hero'), version: z.literal(1), … })` in a discriminated union on `type`; unknown fields are refused, also when they come from the AI                                                   |
| W7  | Pixel ID, GA4 ID and WhatsApp number cannot carry code into the page                                                                      | `sites.ts`             | `/^\d{5,20}$/` for the Pixel, `/^G-[A-Z0-9]{4,20}$/` for GA4, an E.164 phone number                                                                                                                                       |
| W8  | A draft has a version that goes up with every change of the site, its pages, its order and its settings                                   | `sites.ts`             | `draftVersion` (integer) on the site, raised in the same transaction as each change, and sent with every site. Publishing needs it (P2)                                                                                   |

### Suggestions

- Reserved paths (`/blog`, `/offers`, `/api`, `/_next`, `/sitemap.xml`, `/robots.txt`): compare after lower-casing and decoding.
- Limit pages per site, sections per page and the size of a page's JSON, so one site cannot fill a snapshot with megabytes.
- Saves send the version they started from and get 409 when somebody else saved since, as the campaign draft does.

## 3. Publishing, versions and snapshots

Proposed files: `packages/contracts/src/modules/website/versions.ts`, `snapshot.ts`; `apps/worker/src/jobs/website/publish.ts`.

### Blocking

| #   | Needed                                                             | Where                            | Plain fix                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | Publishing and rolling back go only through the gateway            | publish and rollback routes      | `gateway.execute({ type: 'site.publish', input })`. No route and no job of yours publishes in another way. The rules are in the gateway: do not check roles for approval yourself                       |
| P2  | What is published is what was approved                             | `publish.ts` (worker)            | The job carries `draftVersion`. Freeze that draft when the job is queued (`onQueued`, in its transaction), or stop when the site has another version by then. Never publish "whatever the draft is now" |
| P3  | A job that runs twice makes one version                            | `b-website.prisma`, `publish.ts` | Store the job ID on `site_versions` with `@@unique([businessId, jobId])`; on a repeat, go on from the row that is there                                                                                 |
| P4  | Two publishes make two ordered versions, and the newest stays live | `publish.ts`                     | Number the version under a lock on the site's row; update the host map only when no higher version is live                                                                                              |
| P5  | A snapshot holds only what a visitor may see                       | `snapshot.ts`                    | A strict schema of its own, not the database rows: no drafts, hidden pages, member names, approval IDs or form settings such as spam limits. The consent wording is in it, with the version of the form |
| P6  | The renderer cannot show one business's site for another's host    | `snapshot.ts`, host map          | Host → one `siteId` and `versionId`; lower-case the host, drop the port, match it whole. Unknown: "site not found". The key of the renderer reads `sites-published` only                                |

### Suggestions

- Validate the snapshot again in the renderer; when it fails, keep serving the last good one.
- Upload the snapshot first and change the host map last, so a visitor never sees half a publish.

## 4. Domains

Proposed files: `packages/contracts/src/modules/website/domains.ts`; `apps/api/src/modules/website/domains.ts`; `apps/worker/src/jobs/website/domains.ts`.

### Blocking

| #   | Needed                                                                        | Where                     | Plain fix                                                                                                                                                                                                                                                                                         |
| --- | ----------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | A domain goes live only through the gateway                                   | go-live route             | `gateway.execute({ type: 'domain.go_live', input: { domainId } })`. The host map gets the domain in the handler of `domainGoLiveJob`, nowhere else                                                                                                                                                |
| D2  | The client's own server (`origin.abc.com`) is a public address (SSRF)         | `domains.ts`              | Accept a host name only: no scheme other than https, no path, port, user name or IP address. Look it up and refuse it unless **every** address passes `isPublicAddress` from `@marketing-os/core/fetch`                                                                                           |
| D3  | …and is still public when it is used                                          | go-live job, `apps/sites` | A DNS entry can change after the check. Check again in the go-live job and regularly afterwards; our own servers fetch only with the safe fetcher of `@marketing-os/core/fetch` (it checks each redirect too). The renderer passes on only to the stored origin, never to a host from the request |
| D4  | A domain belongs to one business, and whoever adds it must prove it is theirs | `b-website.prisma`        | Unique on the whole platform once verified; an unverified claim blocks nobody. "Used by somebody else" is a plain 409 that does not say by whom. **This needs a read across businesses: tell me first, as for one business per Facebook Page (D23)**                                              |
| D5  | Changing the origin or the mode of a live domain needs approval too           | `domains.ts`              | Treat it as a new go-live: the change waits as a draft and `domain.go_live` applies it                                                                                                                                                                                                            |
| D6  | Our own names cannot be taken                                                 | `domains.ts`              | Refuse the platform domain and its subdomains, `localhost`, `.local`, `.internal` and names without a dot; store the punycode form                                                                                                                                                                |

### Suggestions

- The rewrite rules people paste are made from checked values only, so a domain name cannot add lines to somebody's Nginx file.
- `notReadyReason` (see the notes) is shown to people: "Add the DNS record first", not Vercel's own text.

## 5. Forms and the public endpoint

Proposed files: `packages/contracts/src/modules/website/forms.ts`; `apps/api/src/modules/forms/`.

### Blocking

| #   | Needed                                                                       | Where                     | Plain fix                                                                                                                                                                                                                                                    |
| --- | ---------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1  | The business comes from the site's host and the form ID, never from the body | public submit route       | Host → site → business from the published host map; then the form with `ctx.db`, so a form of another business is 404. The body schema is a `strictObject` without `businessId` and `siteId`. **Host → business is a read across businesses: tell me first** |
| F2  | Consent wording is ours, not the browser's                                   | submit route, `forms.ts`  | The browser sends only `consents: ['whatsapp']`. Look the wording up in the **published** version of the form and pass that text on. A box is never ticked in advance, and the form also works without a tick                                                |
| F3  | One box per channel, and the wording names the business and the channel      | `forms.ts`                | `consents: { whatsapp: { wording } \| null, email: { wording } \| null }`, 1 to 1000 characters. No "I agree to everything" box                                                                                                                              |
| F4  | Contacts only through the shared service                                     | submit handler            | `contacts.fromWebsiteForm(...)`. No `ctx.db.contact…`, and no `lead.received` of your own                                                                                                                                                                    |
| F5  | Rate limits per IP and per form                                              | submit route              | `rateLimit(...)` from `apps/api/src/auth/rate-limit.ts`, twice: by IP and form, and by form alone. Our proposal, as settings: 5 a minute per IP and form, 60 a minute per form. The IP comes from `req.ip`, never from a header you read yourself            |
| F6  | A repeat is one submission                                                   | submit route, `forms.ts`  | The page makes a `submissionId` (UUID) once per filled form and sends it with every try. `@@unique([businessId, submissionId])`; the service returns the first result for it                                                                                 |
| F7  | Honeypot and fill time, without telling the sender                           | submit route              | Spam gets the same friendly answer as a good submission, and is stored with its spam score only. Measure the fill time with a signed time stamp of ours, not with a number from the browser                                                                  |
| F8  | The answer gives nothing away                                                | response schema           | `{ status: 'received' }`. Never the contact ID, "matched", or that a phone number is known                                                                                                                                                                   |
| F9  | CORS allows only the live domains of that site                               | submit route              | Compare `Origin` with the domains of the site; no `*`, no credentials. It is not a protection against scripts: F5 and F7 are                                                                                                                                 |
| F10 | Sizes are limited, and answers are checked against the form                  | submit route              | Body of at most 64 KB, at most 50 fields; an unknown field is refused; required fields and types from the published form                                                                                                                                     |
| F11 | "Delete my data" and 90 days                                                 | `b-website.prisma`, a job | `form_submissions` holds personal data: composite key to `contacts` with `Restrict`, IP and browser cleared after 90 days by a scheduled task. **The erase job must delete these rows: tell me when the table exists, I add it in `packages/db`**            |

### Suggestions

- The success message and "Continue on WhatsApp" are text and a phone number, never HTML or a free link.
- `form.submitted` as an outbox event: `lead.received` already tells every consumer about a new lead. Add another event only when
  something needs submissions without a contact.

## 6. Changes to shared files these contracts will need (I review them)

- `a-business.prisma`: your back-relations. `apps/worker/src/jobs.ts` and `apps/api/src/server.ts`: one line each to connect the website module.
- `docs/decisions/D25-business-export.md`: your new tables in the export order. The isolation suite: every new route.
