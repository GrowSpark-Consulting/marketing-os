# Contract request: ad account checks, default Page and refresh (Week 3, day 15)

From: Developer B (web) · To: Developer A (contracts, API, Meta connector) · Status: **open**, 22 Dec 2026

The Week 3 Backend Plan (day 15) gives Developer A the ad account sync (`meta_ad_accounts`, `meta_pages`),
the daily re-check, a manual Refresh, and endpoints to "list ad accounts with their checks; list Pages
and Instagram accounts; choose the business's default ad account and Page". The DEV-B plan (day 15)
gives Developer B the ad account picker with those checks, the reasons ads cannot run, and the default
account/Page and refresh.

## What Day 15 already uses from `shared/connections.ts` (D23)

Built on `main` against mocks: the selected ad account's `accountStatus`, `currency`, `timezone`,
`hasPaymentMethod`, `pixelExternalIds`, `problems` and `warnings`; Pixels' `lastEventAt`; selected Pages;
`POST …/assets/refresh` (the page then reads `GET …/assets` until `syncing` is false). Nothing in this
request changes those fields.

## Questions

1. **Spend cap.** The plan stores each account's spend cap. Can `adAccountAssetSchema` get
   `spendCap: moneySchema.nullable()` (minor units + currency, rule 16; null when there is none), and
   `amountSpent` against it if Meta gives it? Day 15 would show "Spend cap reached" as a reason ads
   cannot run.
2. **Linked Page.** The plan stores the ad account's linked Page. Is that one Page ID per account
   (`linkedPageExternalId: metaExternalIdSchema.nullable()`) or a list? Today the Page check passes when
   any selected Page is usable.
3. **Meta's reason.** For a disabled or unsettled account the plan says "shown as 'cannot run ads'
   with Meta's reason". Will there be a field for it (for example `disableReason`, mapped to our own
   enum like `accountStatus`, never Meta's free text)? Today the screen uses its own sentence per
   `accountStatus`.
4. **Default Page.** `META_ASSET_SELECTION_LIMITS` allows one ad account (so the selected one is the
   default) but up to 10 Pages. Is the default Page a new flag (`isDefault`) or a separate
   `PUT …/connections/meta/defaults { adAccountId, pageId }`? Who may set it (Owner + recent
   sign-in like the selection, or `business.settings`)?
5. **Business currency and time zone.** Day 15 warns (does not block) when the ad account's currency or
   time zone differs from the business's. Should the API refuse such an account instead, or add a
   `currency_mismatch` / `timezone_mismatch` warning so every screen agrees?
6. **Pixel "recent".** The screen calls a Pixel quiet after 7 days without events (`PIXEL_RECENT_DAYS`),
   and also honours `pixel_not_receiving_events`. Which window does the sync use? If it always sets the
   warning, the screen can drop its own window.
7. **Refresh job.** `refreshConnectedAssetsResponseSchema` returns a `jobId`. Does `GET …/jobs/{jobId}`
   serve it (with `kind`), and is `syncing` on `GET …/assets` true for the whole job? The screen relies on
   `syncing`.
8. **Routes on staging.** When do the day 13 connection routes and the day 15 sync land on `main`? Day 15
   cannot be checked end to end (GrowSpark's account on staging) until then.
