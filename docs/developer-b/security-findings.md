# Security and production-readiness findings (Developer B)

Reviewed on 24 Dec 2026 against `main` at 9982e2c plus the open pull requests #53 to #56 and the pull
request that adds this file. This is a code review with the automatic tests named below. It is not a
penetration test, and nothing here was checked on a deployed API, because there is none yet.

## Open

| #   | Severity | Finding                                                                                                                                                                                                      | Owner            | Next step                                                                                                                                                           |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Medium   | The secret scan fails on `main` and on every branch: the fake Meta test secret came back under the squash commit 66e1673. #51 and #52 were merged with this check red, so a real leak could have been missed | Both             | Merge #53. Do not merge with a red secret scan again                                                                                                                |
| S2  | Medium   | The web app has no script policy (CSP `script-src`). Only framing, plugins and `<base>` are covered                                                                                                          | B                | Add a nonce in `apps/web/src/proxy.ts` with Clerk's hosts; send it as `Content-Security-Policy-Report-Only` on staging first, because a wrong policy blocks sign-in |
| S3  | Medium   | The Privacy Policy is public with placeholder text that makes commitments nobody has approved                                                                                                                | Raja             | [legal-content-checklist.md](legal-content-checklist.md)                                                                                                            |
| S4  | Low      | Videos from action cameras can keep positions recorded as a data track (GPMF, CAMM). Phone location metadata is removed (#55)                                                                                | B, product: Raja | Accept for V1, or allow `ffmpeg` (D22 says no)                                                                                                                      |
| S5  | Low      | Activity entries written before #55 can contain the user's file names                                                                                                                                        | A and B          | Decide whether to clean them; the log is append-only (rule 18)                                                                                                      |
| S6  | Low      | `/design` (component samples, no real data) is public on every deployment                                                                                                                                    | B                | Hide it on production when the production environment exists                                                                                                        |
| S7  | Low      | At 320 px the component page scrolls sideways by 24 px. 375 px and wider are fine                                                                                                                            | B                | Find the component and fix it with the next layout change                                                                                                           |

## Fixed in the open pull requests

| Finding                                                                                                                 | Where    |
| ----------------------------------------------------------------------------------------------------------------------- | -------- |
| No security headers on the web app: it could be framed by another site (clickjacking)                                   | This one |
| A failed website-scan retry was hidden, and a scan that could not be read was polled for ever                           | This one |
| Privacy page: only `https:`, `mailto:` and same-site links are rendered as links; `javascript:` and markup show as text | This one |
| The Brain editor and scrolling tables were wider than a phone screen                                                    | This one |
| Media: storage keys re-checked against the business, file names out of logs and activity, damaged files no longer stuck | #55      |
| Meta connect: the result of the background job is awaited; missing permissions and cancelled re-login are shown         | #54      |
| Contacts: failed erase, partly failed saves and stopped imports are reported as such                                    | #56      |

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
| Dependencies                   | `pnpm audit`: no known vulnerabilities on 24 Dec 2026                                                                                             | Also a CI step                                                                                 |

## Not checked

- Anything on a deployed API: rate limits behind Render's proxy, CORS with the real addresses, headers.
- Real Meta sign-in, callbacks and signatures from Meta.
- Cloudflare R2: bucket policy, CORS, the public address.
- Screen readers. Labels, roles and keyboard use are covered only by component tests.
