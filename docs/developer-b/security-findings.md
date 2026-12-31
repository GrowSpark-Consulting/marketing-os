# Security and production-readiness findings (Developer B)

Reviewed on 24 Dec 2026 against `main` at 9982e2c plus #53 to #57, which are merged now. Days 16 to 18 were
added on 28 Dec 2026. This is a code review with the automatic tests named below. It is not a
penetration test, and nothing here was checked on a deployed API, because there is none yet.

## Open

| #   | Severity | Finding                                                                                                                                                                                                                                                                  | Owner            | Next step                                                                                                                                                           |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S2  | Medium   | The web app has no script policy (CSP `script-src`). Only framing, plugins and `<base>` are covered                                                                                                                                                                      | B                | Add a nonce in `apps/web/src/proxy.ts` with Clerk's hosts; send it as `Content-Security-Policy-Report-Only` on staging first, because a wrong policy blocks sign-in |
| S3  | Medium   | The Privacy Policy is public with placeholder text that makes commitments nobody has approved                                                                                                                                                                            | Raja             | [legal-content-checklist.md](legal-content-checklist.md)                                                                                                            |
| S4  | Low      | Videos from action cameras can keep positions recorded as a data track (GPMF, CAMM). Phone location metadata is removed (#55)                                                                                                                                            | B, product: Raja | Accept for V1, or allow `ffmpeg` (D22 says no)                                                                                                                      |
| S5  | Low      | Activity entries written before #55 can contain the user's file names                                                                                                                                                                                                    | A and B          | Decide whether to clean them; the log is append-only (rule 18)                                                                                                      |
| S6  | Low      | `/design` (component samples, no real data) is public on every deployment                                                                                                                                                                                                | B                | Hide it on production when the production environment exists                                                                                                        |
| S7  | Low      | At 320 px the component page scrolls sideways by 24 px. 375 px and wider are fine                                                                                                                                                                                        | B                | Find the component and fix it with the next layout change                                                                                                           |
| S8  | Medium   | An Editor can retry a campaign after an Owner or Admin cancelled its scheduled start, or after "Pause all campaigns" stopped it while it was being published, without a new approval (`packages/gateway/src/meta/campaign-actions.ts`: retry has `needsApproval: false`) | A                | Decide whether this is intended (asked in #71)                                                                                                                      |

## Fixed

All on `main` since #53 to #57.

| Finding                                                                                                                                                 | Where |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| S9: a submit was not tied to the version the person saw. The server checks `version` (#78) and the web app sends the one on the screen (day 21 screens) | #78   |
| S1: the secret scan failed on `main` (a fake test secret). It passes on every open pull request on 28 Dec                                               | #53   |
| No security headers on the web app: it could be framed by another site (clickjacking)                                                                   | #57   |
| A failed website-scan retry was hidden, and a scan that could not be read was polled for ever                                                           | #57   |
| Privacy page: only `https:`, `mailto:` and same-site links are rendered as links; `javascript:` and markup show as text                                 | #57   |
| The Brain editor and scrolling tables were wider than a phone screen                                                                                    | #57   |
| Media: storage keys re-checked against the business, file names out of logs and activity, damaged files no longer stuck                                 | #55   |
| Meta connect: the result of the background job is awaited; missing permissions and cancelled re-login are shown                                         | #54   |
| Contacts: failed erase, partly failed saves and stopped imports are reported as such                                                                    | #56   |

## Checked

| Area                           | Result                                                                                                                                            | Evidence                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Tenant isolation, business ID  | Every business route answers 404 for another business, an unknown ID and a malformed ID                                                           | `apps/api/src/routes/business-routes.isolation.test.ts` (walks the route registry; runs in CI) |
| Roles                          | Checked in the API from the permission map; the UI only hides what the API also refuses                                                           | Integration tests per route; `media.integration.test.ts` in #55                                |
| Recent sign-in                 | Needed to connect, reconnect or disconnect; the router refuses to start without it                                                                | `apps/api/src/auth/connected-account-change.ts`                                                |
| Session                        | Business pages send a signed-out visitor to sign-in; the API needs a token on every route except Meta's callbacks, the deletion status and health | Playwright on the staging web app, 24 Dec                                                      |
| Meta sign-in state             | Random, stored as a hash, single use, tied to the user, 10 minutes                                                                                | `packages/gateway/src/meta/connections.ts`                                                     |
| Tokens and keys in the browser | None. The browser sees only the API address, Clerk's publishable key and the mock switch; mocks are off in production builds                      | Search of `apps/web/src` for `NEXT_PUBLIC_` and storage use                                    |
| Browser storage                | Sidebar state, a dismissed notice, the invitation token and the business being connected (both removed after use)                                 | Search of `apps/web/src`                                                                       |
| Error messages                 | Known reasons get a sentence, unknown ones only a reference number                                                                                | `apps/web/src/lib/api/errors.ts`                                                               |
| Idempotency, double clicks     | A key per create or send action; buttons are disabled while it runs                                                                               | `newIdempotencyKey` in `apps/web/src/lib/api/hooks.ts`                                         |
| Signed uploads                 | Type and size are part of the signature; the real type is read from the file afterwards                                                           | Integration tests with MinIO in CI (#55)                                                       |
| XSS                            | No `dangerouslySetInnerHTML` in the web app; Markdown is rendered as React text                                                                   | Search; `legal-markdown.test.tsx`                                                              |
| External links                 | Open with `noopener noreferrer`                                                                                                                   | Search; `legal-markdown.test.tsx`                                                              |
| Dependencies                   | `pnpm audit`: no known vulnerabilities on 28 Dec 2026                                                                                             | Also a CI step                                                                                 |

## Checked on 28 Dec 2026 (days 16 to 18, #64 to #68)

| Area                   | Result                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Secrets in the web app | `storageKey` appears neither in the web app nor in the contracts. Only the API address, the Clerk key and mock switches are public   |
| Media helper for Ads   | Reads only the current business; unknown, deleted and other businesses' items are left out alike (integration test, #67)             |
| Paid AI requests       | One idempotency key per click, and the button is disabled while one runs (component test)                                            |
| Landing page address   | Checked in the browser with the contract's own schema (public http or https only). The server checks again and opens the page itself |
| Consent                | Decided on the server (`packages/gateway/src/consent.ts`). The web app only shows it                                                 |
| Imports                | The worker sends no `lead.received` for imported contacts                                                                            |
| Read-only roles        | Viewers get no buttons in the wizard, and Editors none for the spend limit. This is display only: the API's permission check decides |

## Checked on 28 Dec 2026 (day 19, #71 to #74)

| Area                  | Result                                                                                                                |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Submitting            | One key per submit; a lost answer is never shown as success. Viewers get no button; the API decides (component tests) |
| Payment               | No card field in our app. Meta's script loads only for someone who may act on a campaign that needs a payment method  |
| Campaign from a visit | Only the current business's own campaigns and ads are found; anything else finds nothing (integration test)           |

## Checked on 28 Dec 2026 (day 20)

| Area               | Result                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Pause that failed  | Shown as an alert that the campaign may still be spending, on its page and in the list; never as paused (component tests) |
| Roles              | Viewers get no buttons, Editors no "Pause all"; the API decides (component tests against the mock API)                    |
| Texts from outside | Names and messages that come from Facebook are shown as text, never as HTML or as a link                                  |

## Not checked

- Anything on a deployed API: rate limits behind Render's proxy, CORS with the real addresses, headers.
- Real Meta sign-in, callbacks and signatures from Meta.
- Cloudflare R2: bucket policy, CORS, the public address.
- Screen readers. Labels, roles and keyboard use are covered only by component tests.

## Week 4 website module (day 28, 31 Dec 2026)

A code review with the tests named here, on the draft pull requests #100 to #111. Nothing was checked on a deployed
renderer or API.

| Area                              | Result                                                                                                                                                                                         |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A host shows only its own site    | The renderer reads the host map entry and checks its host, site and version against the snapshot (`apps/sites`, site-loader tests). The host map is written only from live domain claims       |
| Public form endpoint: business    | From the `Origin` through the live host claim, never from the body; a form of another business through this host is 404 (`forms.integration.test.ts`)                                          |
| Public form endpoint: CORS        | Only the live origin of that site, no credentials; any other origin gets no CORS header and 404 (same test)                                                                                    |
| Public form endpoint: limits      | 5 a minute per IP and form, 60 a minute per form; 429 with `Retry-After` (integration test, and a burst test in `public-forms.test.ts`)                                                        |
| Spam                              | Honeypot, signed start token, minimum fill time; spam gets the same answer and is stored without answers or IP                                                                                 |
| Stored content cannot run scripts | Section text is rendered as text, links only `http(s):`, `mailto:`, `tel:` and same-site paths; every page has a script policy with a new nonce, and no script runs without it (`csp.test.ts`) |
| Folder mode                       | A private or internal own-server address is refused when added and at every check (connector-vercel tests)                                                                                     |
| IP addresses of visitors          | Cleared 90 days after the submission by a hidden task per business (`form.privacy_cleanup`)                                                                                                    |

Open for Week 4:

| #   | Severity | Finding                                                                                                                                                                                                                           | Owner | Next step                                                                                      |
| --- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------- |
| S10 | Low      | In folder mode (mode 2) the renderer passes other paths to the client's own server by name. If that name later points to a private address, Vercel's network fetches it, not ours. The domain check marks such a domain as failed | B     | Take a domain off the host map when its own server stops being public, not only mark it failed |
| S11 | Medium   | The renderer's R2 token is described as read-only for `sites-published`; nobody has checked the token's real permissions                                                                                                          | A     | Step 4 of the staging runbook §12                                                              |
| S12 | Low      | The form limits are defaults in code (`PUBLIC_FORM_LIMITS`), not platform settings yet                                                                                                                                            | B     | Read them from `platform_settings` when the settings reader for B's modules exists             |
