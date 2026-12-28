# Week 3 summary (project days 15–21)

Written on day 21, 28 Dec 2026, by Developer A against `main` at 9173c75 plus the day 21 pull request (#78).
Week 3 plan: `docs/Week-3-Backend-Plan.pdf`. Developer B's own status: `docs/developer-b/`.

**In one line:** everything Week 3 asked Developer A to build for Meta Ads is built and tested, but only on recorded answers:
**no call to Meta has been made yet**, because there is no Meta app, and staging has no API or worker.

## 1. Exit criteria (Week 3 plan, section 2)

"Built" means in the code, with tests in CI on recorded Meta answers. "Live" means seen with Meta.

| #   | Criterion                                                                                                            | Status                                  | Proof / what is missing                                                                                                                                                                          |
| --- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Ad accounts show status, currency, timezone, payment method, Pixel and Page                                          | **Built**; live blocked by the Meta app | `meta-connection`, `meta-sync` tests; #60, web #48, #54                                                                                                                                          |
| 2   | Lead forms; every new lead by webhook, a contact with consent and timeline, the team is told                         | **Built**; live blocked by the Meta app | `meta-leads.integration.test.ts`; #61, web #64                                                                                                                                                   |
| 3   | A missed webhook is caught by the backup check, without duplicate contacts                                           | **Built**; live blocked by the Meta app | the same file (safety net every 15 minutes); #61, #62                                                                                                                                            |
| 4   | The wizard saves a draft through all six steps, with checks at each                                                  | **Built**                               | `campaign-drafts`, `campaign-ad-steps`, `campaign-checklist` tests; #62, #63, web #70                                                                                                            |
| 5   | AI writes three ad texts from the Business Brain in the chosen language                                              | **Built** (tests use a stand-in model)  | `campaign-ad-steps.integration.test.ts`; #63                                                                                                                                                     |
| 6   | Checklist and spend guardrails (monthly limit, daily change) block unsafe campaigns                                  | **Built**; numbers wait for Raja        | `ad-spend`, `campaign-checklist` tests; D27, #63                                                                                                                                                 |
| 7   | Publishing needs approval, makes everything paused, survives a failure without duplicates, checks payment, then runs | **Built, switched off**; live blocked   | `campaign-publish.integration.test.ts`; D29, #69                                                                                                                                                 |
| 8   | Campaign list with status, spend, leads, cost per lead; pause, resume, budget through the gateway                    | **Built**; live blocked                 | `campaign-management.integration.test.ts`; D30, #76, #77                                                                                                                                         |
| 9   | Start dates, end dates and every Meta sync in the scheduled-task registry; both dates in the Module 6 list           | **Partly**                              | Starts and syncs are. **An end date is not a task of ours:** Meta itself stops the ad set, and the status sync notices it. It shows on the campaign, not in the list. Module 6 has no screen yet |
| 10  | Insights hourly and nightly; the dashboard endpoint gives the numbers of V1 plan 3.1                                 | **Built** (API); Dev B's screen is next | `meta-dashboard.integration.test.ts`; D30, D31, #78                                                                                                                                              |
| 11  | One real GrowSpark lead campaign ran and its leads reached contacts                                                  | **Not done: blocked**                   | Needs the Meta app, staging and Raja's test budget. The checklist is ready: runbook, section 11                                                                                                  |

Also asked for on day 21: the isolation suite walks every Week 3 route (done); App Review material (written, not recorded:
`docs/meta/app-review.md`); security check (section 9); deploy to staging (not possible: not paid).

## 2. What was done this week

| Day | Developer A                                                                                                    | Developer B                                          |
| --- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 15  | Scheduled-task API, daily check of ad accounts and Pages, one queue per ad account (#60)                       | Ad account checks (#48)                              |
| 16  | Lead forms, lead webhook, backup check (#61)                                                                   | Lead form builder, leads inbox (#64)                 |
| 17  | Campaign drafts, steps 1 and 2, targeting search (#62)                                                         | Wizard (#70)                                         |
| 18  | Images, AI texts and audiences, checklist, spend limits (#63)                                                  | Wizard steps 3 and 4, media for ads (#67, #68, #72)  |
| 19  | Publishing through the gateway, switched off (#69)                                                             | Submit and status screens (#71, #73, #74)            |
| 20  | Pause, resume, budget, pause all, numbers and status syncs, monthly limit watch (merged through #76, #77)      | Managing a running campaign (#76, #77)               |
| 21  | Dashboard and Explain API, campaigns on hold, draft versions, App Review pack, controlled-test checklist (#78) | Review of day 20; the dashboard screen can start now |

## 3. Decisions made this week

| Record                | What                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| D23 (days 15, 16, 17) | Daily sync, limits per ad account, Page tokens; lead forms and webhook; one business per Page              |
| D26                   | Campaign goals ("Get leads" only is on), wizard drafts, targeting rules                                    |
| D27                   | Monthly limit before the first publish, 20 % a day, AI changes need approval                               |
| D28                   | Image rules, AI texts, checklist, landing page check                                                       |
| D29                   | Publishing: two switches, everything paused first, unknown results looked up                               |
| D30                   | Running campaigns: a pause always works, changes in Ads Manager are taken over, 80/90/100 % of the limit   |
| D31                   | Dashboard, ad fatigue, Explain, campaigns on hold, draft versions                                          |
| CLAUDE.md             | `@marketing-os/db/meta-webhooks` as a narrow exception; new enum values are announced to Dev B first (#75) |

## 4. Moved items

| Item                                                                  | Moved to                                          | Why                                                                       |
| --------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------- |
| The live GrowSpark campaign                                           | When the Meta app and staging exist               | Not possible before                                                       |
| Sending App Review                                                    | Day 22, or when Business Verification is approved | Material ready; recordings need the app                                   |
| Deploy to staging                                                     | When Render and R2 are paid                       | Open since Week 2                                                         |
| End dates in the Module 6 list                                        | With the Module 6 screen                          | Shown on the campaign now; needs a decision whether they belong there too |
| The other campaign goals (WhatsApp, website visits, calls, followers) | After "Get leads" is proven live                  | D26: mapped, switched off                                                 |

## 5. Open items

| Item                                                                                                                            | Owner         | When                                        |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------- |
| **Forwarder** for the shared Meta app: app removed, data deletion **and lead webhooks** to the right client deployment (D23)    | A             | Day 22                                      |
| Meta Ads dashboard screen with Explain; hold and `version` on the campaign screens                                              | B             | Now (contract notes, day 21)                |
| `version` required on submit                                                                                                    | A             | When the web app sends it                   |
| Terms of service page                                                                                                           | B, text: Raja | Before App Review                           |
| Record the App Review clips                                                                                                     | A and B       | When the app and the dashboard screen exist |
| Scheduled Tasks screen (Module 6)                                                                                               | B             | Week 5 plan                                 |
| Controlled test, both rounds                                                                                                    | A, Raja       | When the app and staging exist              |
| Alert when a Page with running campaigns sends no leads for 24 hours; video ads                                                 | A             | Day 22 (Week 4 plan)                        |
| `runSerializable` test failed at times on a busy machine and once in CI: it allowed 3 attempts where the product makes 8. Fixed | A             | Done, day 21                                |

## 6. For Raja, in plain words

**Raja decided already:** clients connect with "Connect with Facebook" and buy nothing from us; ad spend is billed by Meta to the
client; only the Owner connects accounts; the wording of the connect and data-deletion pages; one Meta app for all clients
with a forwarder in GrowSpark's own deployment; every scheduled job is listed for Module 6.

**We need Raja to do or arrange:**

1. **The Meta app and Business Verification.** The longest wait of all, and nothing can be tried with Facebook before it. If
   verification has not been sent in, please send it now (company registration and proof of address).
2. **Pay for Render and Cloudflare R2** (staging: about USD 14 a month). Meta must be able to reach our server.
3. **Access to a real business account:** portfolio, ad account with a payment method, Page, linked Instagram account.
4. **Approve the privacy policy** with the CA, and give us **terms of service**. Meta asks for both. Terms do not exist yet.
5. **Confirm the support email address** and an app icon for the Meta app.
6. **The test campaign:** total budget, offer, image, area, dates, and GrowSpark's own privacy policy link.
7. **Name the watcher** who keeps Ads Manager open during the test.

**Our proposals, already built this way: please say yes or change them:**

1. A budget change above **20 %** in a day needs approval; every AI change to a live ad needs approval; suggested monthly
   limits from ₹10,000 to ₹1,00,000 (D27).
2. At **80 % and 90 %** of the monthly limit Owners are told; at **100 %** all campaigns of the ad account are paused, and only an
   Owner or Admin can start them again, after raising the limit or in the new month (D30, D31).
3. "Pause all" puts campaigns on hold: only an Owner or Admin can resume them (D31).
4. The dashboard warns when one person saw an ad more than **3 times in 7 days** and clicks fell by **20 %** (D31).
5. Best and worst campaign only among those with **5 leads** or more. Explain costs 10 credits and is free for 24 hours after.
6. Reach is shown as "people on an average day", because Facebook's daily numbers cannot be added up.

**Still waiting from Week 2:** onboarding wording (D18), consent wording for imports (D19), each client's OpenAI spending cap,
when to build the business export (D25).

## 7. Everything to check live with Meta, in one list

Nobody has seen any of this with the real Meta yet. S: a sandbox account can show it. R: only the real one. Write the result
here and in the decision.

**Connecting and accounts (D23)**

| #   | Check                                                                                                | How | Result |
| --- | ---------------------------------------------------------------------------------------------------- | --- | ------ |
| 1   | What the client shared is listed right (`granular_scopes`, `client_business_id`)                     | R   |        |
| 2   | The code exchange takes our `redirect_uri`                                                           | R   |        |
| 3   | What Meta sends when the app is removed, and for data deletion                                       | R   |        |
| 4   | The unit of `amount_spent`; `spend_cap` when none is set                                             | R   |        |
| 5   | A Page token comes with the system-user token and does not expire                                    | R   |        |
| 6   | The usage headers: keyed by business or ad account, their units, the error codes at a limit          | R   |        |
| 7   | A payment method that was removed, or an account that was disabled, shows after the next daily check | R   |        |
| 8   | One ad account at its limit does not hold up the others                                              | R   |        |

**Leads (D23, day 16)**

| #   | Check                                                                                                        | How | Result |
| --- | ------------------------------------------------------------------------------------------------------------ | --- | ------ |
| 9   | The webhook handshake succeeds in the App Dashboard                                                          | R   |        |
| 10  | Subscribing a Page to `leadgen` and ending it                                                                | R   |        |
| 11  | A test lead arrives with a valid signature and has the fields we read (consent answers, campaign and ad IDs) | R   |        |
| 12  | Meta accepts our form: questions, privacy link, thank-you text, consent boxes, language                      | R   |        |
| 13  | Listing the forms of a Page, and what their status says                                                      | R   |        |
| 14  | Reading a form's leads since a time (the backup check)                                                       | R   |        |
| 15  | The Page's Leads Access Manager lets our app read                                                            | R   |        |

**Building a campaign (D26, D28)**

| #   | Check                                                                                       | How | Result |
| --- | ------------------------------------------------------------------------------------------- | --- | ------ |
| 16  | The shape of the audience estimate                                                          | S   |        |
| 17  | Places by key, above all Indian postcodes; an Indian address given as text                  | S   |        |
| 18  | The smallest budget for lead campaigns in INR                                               | R   |        |
| 19  | The radius for housing, jobs and financial ads in India                                     | S   |        |
| 20  | "Get calls": the destination value, before it is switched on                                | S   |        |
| 21  | Currencies Meta counts in whole units (HUF, IDR, TWD)                                       | R   |        |
| 22  | An image upload gives a hash, the same for the same file                                    | S   |        |
| 23  | 4:5 and 1.91:1 images of 600 px; how a carousel is cropped; a carousel with an instant form | S   |        |
| 24  | Which buttons go with a landing page                                                        | S   |        |

**Publishing (D29)**

| #   | Check                                                                                 | How | Result |
| --- | ------------------------------------------------------------------------------------- | --- | ------ |
| 25  | The four creates and switching on, as recorded                                        | S   |        |
| 26  | `https://fb.me/` as the link of an ad with an instant form                            | S   |        |
| 27  | Whether a special category needs its country                                          | S   |        |
| 28  | Daily and total budget are the amounts we show                                        | S   |        |
| 29  | A start time that has passed or was moved                                             | S   |        |
| 30  | A new object is in Meta's list within 20 seconds, with our mark in its name           | S   |        |
| 31  | Deleting: what goes with the campaign, and the error for something that is gone       | S   |        |
| 32  | An ad account without an Instagram account                                            | R   |        |
| 33  | Whether Meta reviews ads while they are paused                                        | R   |        |
| 34  | Whether we may read the payment method                                                | R   |        |
| 35  | Ads in the EU are refused without a payer and a beneficiary (we do not send them yet) | R   |        |

**Running, numbers and the dashboard (D30, D31)**

| #   | Check                                                                                               | How | Result |
| --- | --------------------------------------------------------------------------------------------------- | --- | ------ |
| 36  | A budget change: the unit, and how often Meta allows one                                            | S   |        |
| 37  | Insights for chosen campaigns, and for deleted ones                                                 | R   |        |
| 38  | The end time of an ad set, and what comes when there is none                                        | S   |        |
| 39  | Lists leave out archived and deleted campaigns, and reading one by ID says so                       | S   |        |
| 40  | Leads, spend, impressions, reach of a day and clicks equal Ads Manager, for forms and landing pages | R   |        |
| 41  | How late a change made in Ads Manager, or a rejected ad, shows up here                              | R   |        |
| 42  | The real number of calls in one day, against our 486                                                | R   |        |
| 43  | Seven days as one: one row per campaign, with its frequency                                         | R   |        |
| 44  | Meta's payment window opens for our app (Dev B's blocker 12)                                        | R   |        |

## 8. Week 4 entry check (before day 22)

- [ ] `main` green with #78 merged.
- [x] Week 3 exit criteria ticked, or listed above with a reason. **No date can be given** for the ones that wait for Meta.
- [ ] The live GrowSpark campaign ran and is paused. **Blocked.**
- [ ] Meta Business Verification approved. **Not known to be; Raja.** Without it, day 22 does everything except sending.
- [ ] The **forwarder** designed: it must pass on the two callbacks **and the lead webhooks** (one webhook address per Meta app),
      unchanged so that the signature still holds, and must know which deployment has which Page and which Meta user.
      It needs a decision record and Raja's yes to one point: GrowSpark's own deployment then handles other clients' lead
      IDs (never their answers).
- [ ] A domain for client sites, and the Vercel project under the Pro team (Raja).
- [ ] GrowSpark said which sites we build or connect: a new main website, or only `/blog` and `/offers` (Raja).
- [ ] Dev B has the day 21 notes and starts the dashboard screen.

## 9. Security check (day 21)

- **Webhook route:** the signature is checked first, on the raw body, in constant time, before anything is read or stored; wrong
  signatures stay under the IP limit; Meta's payload has IDs only; an unknown Page is ignored; a repeat is ignored by its
  key. Read again, nothing to fix.
- **What we log about Meta:** our error keeps Meta's code, subcode and trace ID, never its message text; logs carry IDs, counts
  and our own problem codes. No token, no answer of a lead. Nothing to fix.
- **New on day 21:** both routes read through the business's own client and are in the isolation suite. The dashboard's leads
  have the name the inbox already shows, no phone or email. The AI gets numbers and campaign names only, as quoted data, and
  its answer changes nothing.
- **Kept in mind:** a campaign's name is written by people. If someone puts a customer's name in it, it reaches the AI.

## 10. Cost and limit risks

- **Meta calls:** about 486 a day per ad account with something running. The Limited tier may be too small; Full needs App Review.
- **AI:** Explain is 10 credits per new question. A refused answer is asked again, so one can cost 20.
- **The monthly limit reacts up to an hour late.** The account spending limit in Meta is the real backstop.
- **Fixed costs** are unchanged from the Week 2 summary, section 7.
