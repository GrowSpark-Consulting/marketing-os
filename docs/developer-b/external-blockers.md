# External blockers (Developer B)

State on 28 Dec 2026. Developer B cannot clear these alone. Update a row when its acceptance criteria
are met, with the date and the evidence. No dates are promised here unless their owner wrote them down.

| #   | Blocker                                  | Owner                       | Blocks                                     |
| --- | ---------------------------------------- | --------------------------- | ------------------------------------------ |
| 1   | Meta app set-up                          | Raja, with Developer A      | Every real Meta test                       |
| 2   | Access to a real Meta business account   | Raja                        | Real Meta test of assets and health checks |
| 3   | Approved Privacy Policy                  | Raja                        | Meta App Review, production                |
| 4   | Approved consent wording                 | Raja                        | Production use of contact imports          |
| 5   | Production support email                 | Raja                        | Data-deletion page, production             |
| 6   | Object storage on staging (R2)           | Developer A, Raja           | Media, imports and exports on staging      |
| 7   | Daily re-check of the connected accounts | Cleared on 26 Dec 2026      | Nothing                                    |
| 8   | Staging API and worker; production       | Raja (payment), Developer A | All staging checks beyond sign-in          |
| 9   | Ad spend numbers                         | Raja                        | Relying on the spend rules in production   |
| 10  | Campaign submit API and contract         | Cleared on 28 Dec 2026      | Nothing                                    |
| 11  | Publishing switched on                   | Developer A, Raja           | Real test of a submitted campaign          |
| 12  | Meta's payment window                    | Raja                        | Real test of adding a payment method       |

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
  code exchange takes `redirect_uri`, the deauthorise payload, and the unit of `amount_spent`. D26 and D28
  end with the same kind of list for campaigns (targeting, estimates, image upload, buttons, carousels).
- **Can continue:** nothing on these points. Recorded responses are not proof.
- **Done when:** each live point in D23, D26 and D28 (`docs/decisions/`) has a recorded result, and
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

## 7. Daily re-check of the connected accounts: cleared

- **Done by:** Developer A in #60 (day 15): the daily Meta check also re-checks ad accounts and Pages, and calls go
  through one queue per ad account. The dashboard now reports the Facebook step as done once connected.
- **Still to see:** a daily run on staging with a real account (blockers 1, 2 and 8).

## 8. Staging API and worker; production

- **Needed:** a payment method on Render, then sections 6 to 8 of `docs/staging-runbook.md`. For production:
  its own Clerk instance, database, Redis, storage, vault keys and domain.
- **Why it blocks:** on 24 and 28 Dec the planned staging API address answers 404 with Render's "no server".
- **Can continue:** sign-in tests run against the staging web app.
- **Done when:** `/api/v1/health` answers on staging, the seed has run, and the full Playwright suite passes
  with no skipped test.

## 9. Ad spend numbers

- **Needed:** a yes or other values for three points in `docs/decisions/D27`: a budget change above 20% in a
  day needs approval, every change the AI proposes in Assist mode needs approval, and the suggested monthly
  limits (₹10,000 to ₹1,00,000, from the onboarding answer).
- **Why it blocks:** they decide when money is spent without a second person looking.
- **Can continue:** the screens. The web app shows what the server sends and holds none of these numbers.
- **Done when:** D27 no longer says that the numbers wait for confirmation.

## 10. Campaign submit API and contract

**Cleared on 28 Dec 2026** by #69: `packages/contracts/src/shared/campaigns.ts` and its routes are on `main`. The
screens are in #71 and the pull request after it.

## 11. Publishing switched on

- **Needed:** `campaignPublishing` for a test business, on a deployed API with a real ad account (1, 2, 8).
- **Why it blocks:** publishing is off, so every submitted campaign ends as `publishing_off` and nothing is made on
  Facebook. No screen after that status has been seen with a real campaign.
- **Can continue:** all statuses with the mock API (`NEXT_PUBLIC_MOCK_PUBLISHING=1` plays a whole publish).
- **Done when:** a paused campaign was made in a real ad account, and retry and delete were tried on it.

## 12. Meta's payment window

- **Needed from Raja:** the app's public ID as `NEXT_PUBLIC_META_APP_ID` on Vercel, and the web app's domain allowed
  for the JavaScript SDK in the Meta app. Then a try with an ad account without a payment method.
- **Why it blocks:** Meta's reference lists the window (`ads_payment`), but its detailed guide is gone. Whether it
  still opens for our app is not known.
- **Can continue:** without the ID, the button opens the billing page in Ads Manager.
- **Done when:** a card was added in the window, or we decide to keep only the billing page.
