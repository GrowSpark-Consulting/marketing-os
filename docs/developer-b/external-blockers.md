# External blockers (Developer B)

State on 24 Dec 2026. Developer B cannot clear these alone. Update a row when its acceptance criteria
are met, with the date and the evidence. No dates are promised here unless their owner wrote them down.

| #   | Blocker                                  | Owner                       | Blocks                                     |
| --- | ---------------------------------------- | --------------------------- | ------------------------------------------ |
| 1   | Meta app set-up                          | Raja, with Developer A      | Every real Meta test                       |
| 2   | Access to a real Meta business account   | Raja                        | Real Meta test of assets and health checks |
| 3   | Approved Privacy Policy                  | Raja                        | Meta App Review, production                |
| 4   | Approved consent wording                 | Raja                        | Production use of contact imports          |
| 5   | Production support email                 | Raja                        | Data-deletion page, production             |
| 6   | Object storage on staging (R2)           | Developer A, Raja           | Media, imports and exports on staging      |
| 7   | Daily re-check of the connected accounts | Developer A                 | Current ad account health                  |
| 8   | Staging API and worker; production       | Raja (payment), Developer A | All staging checks beyond sign-in          |

## 1. Meta app set-up

- **Needed:** the Meta app with Facebook Login for Business: a configuration for a system-user token
  with the permissions in `META_PERMISSIONS`, the redirect address, the deauthorise and data-deletion
  callback addresses, the Privacy Policy URL, and the app's values in the API and worker environment.
- **Why it blocks:** without the values the API answers 503 `meta_not_configured`.
- **Can continue:** screens, error states and tests on mocks (#54).
- **Done when:** on staging, an Owner completes the Facebook sign-in and the connection shows Connected.

## 2. Access to a real Meta business account

- **Needed:** a business portfolio with an ad account, a Page, a linked Instagram account and a Pixel,
  and a person who may share them with the app.
- **Why it blocks:** D23 lists answers only a live call can give: how shared assets are listed, whether the
  code exchange takes `redirect_uri`, the deauthorise payload, and the unit of `amount_spent`.
- **Can continue:** nothing on these four points. Recorded responses are not proof.
- **Done when:** each "Confirm live" point in `docs/decisions/D23-meta-connection.md` has a recorded result, and
  the currency, time zone, payment method and spend shown match Ads Manager.

## 3. Approved Privacy Policy

- **Needed:** the approved text and its effective date. Questions per sentence:
  `docs/developer-b/legal-content-checklist.md` (#57).
- **Why it blocks:** the page is public with placeholder text that makes unapproved commitments.
- **Can continue:** the page, its renderer and its tests are ready.
- **Done when:** the approved text is live, the placeholder note is gone, and the approval is written down.

## 4. Approved consent wording

- **Needed:** the wording marked draft in D19 (consent basis for imports). D18's onboarding wording is also
  a draft.
- **Why it blocks:** the wording is stored as proof of consent, so contacts imported with a draft keep it.
- **Can continue:** import, export and erase work with the draft on test data.
- **Done when:** D19 and D18 no longer say "draft" and the contract data matches the approved text.

## 5. Production support email

- **Needed:** the confirmed address. The value seeded in `support.email` is only a proposal (D23).
- **Why it blocks:** the data-deletion page shows it to the public.
- **Can continue:** the page takes the address from the API and has a text for when there is none.
- **Done when:** the confirmed address is set by migration and a test message to it is answered.

## 6. Object storage on staging (R2)

- **Needed:** the Cloudflare account and the steps in `docs/staging-runbook.md`, section 10.
- **Why it blocks:** without storage, uploads, imports and exports answer 503.
- **Can continue:** the same code passes against MinIO in CI (#55).
- **Done when:** every step in `docs/developer-b/media-storage-verification.md` (#55) is recorded as passed.

## 7. Daily re-check of the connected accounts (Developer A's code)

- **Request:** in the daily `meta.token_health` job, when `checkToken` finds the connection usable, also run
  the asset sync that "Refresh accounts" uses. It should update account status, spend cap, amount spent and
  Pixel health, set the asset's last-checked time, clear a default that is no longer usable, and notify the
  Owners when an ad account becomes restricted. The contract and D23 describe this; the job only checks the
  token today.
- **Also:** one request queue per ad account (`TODO(day 15)` in `packages/connectors/meta/src/client.ts`),
  and `connect_facebook` reported as done once connected (`apps/api/src/routes/dashboard.ts`, always
  `false` today).
- **Why it blocks:** the health card can show an old state until someone presses Refresh.
- **Can continue:** manual refresh works, and the screen shows when the accounts were last checked.
- **Done when:** a test changes an ad account's status between two daily runs and the stored status, the
  default and the notification follow without a user action.

## 8. Staging API and worker; production

- **Needed:** a payment method on Render, then sections 6 to 8 of `docs/staging-runbook.md`. For production:
  its own Clerk instance, database, Redis, storage, vault keys and domain.
- **Why it blocks:** on 24 Dec the planned staging API address answers 404 with Render's "no server".
- **Can continue:** sign-in tests run against the staging web app.
- **Done when:** `/api/v1/health` answers on staging, the seed has run, and the full Playwright suite passes
  with no skipped test.
