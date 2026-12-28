# Meta App Review pack

Written on day 21, brought up to date on day 23 (28 Dec 2026) by Developer A, for whoever records and submits the review on day 22 and for Raja,
who approves the texts. Sources: V1 plan 3.1 and 6.2, D23, and Meta's documentation as found by search on
28 Dec 2026 (links at the end). Check Meta's form again on the day: it changes.

**Nothing here has been tried with Meta yet.** There is no Meta app.

| Mark  | Meaning                                          |
| ----- | ------------------------------------------------ |
| READY | Built and tested on recorded answers             |
| META  | Waits for the Meta app or Business Verification  |
| LEGAL | Waits for an approved text (Raja, CA)            |
| BUILD | A screen or page of ours that does not exist yet |

## 1. What has to be true before we submit

| #   | Needed                                                                                               | Who               | State                                             |
| --- | ---------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------- |
| 1   | Business Verification approved for the company's portfolio                                           | Raja              | META                                              |
| 2   | A Business-type Meta app with Marketing API and Facebook Login for Business (runbook, `D23`)         | Raja, Dev A       | META                                              |
| 3   | The API, the worker and the web app on an https address a reviewer can open                          | Raja (payment), A | Staging is not paid yet                           |
| 4   | Privacy policy, terms and data-deletion pages live (section 5)                                       | Raja, CA          | The pages are READY; the texts are LEGAL          |
| 5   | The Meta Ads dashboard screen                                                                        | Dev B             | READY (day 21)                                    |
| 6   | **At least one successful call with each permission in the 30 days before submitting** (Meta's rule) | Dev A             | META. The controlled test makes them (runbook 11) |
| 7   | One recording per permission (section 3)                                                             | Dev A and Dev B   | META                                              |
| 8   | The reviewer's login and test business (section 4)                                                   | Dev A             | After 2 and 3                                     |

### Still blocked (day 23)

Nothing in this pack waits for code any more. In the order they hold each other up:

| Blocked on                                                                                                 | Who             | What waits for it                                |
| ---------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------ |
| Business Verification                                                                                      | Raja            | The Meta app going live, and so everything below |
| The Meta app itself                                                                                        | Raja, Dev A     | Every live call, the recordings, the 30-day rule |
| Payment for staging, and its https address                                                                 | Raja            | The reviewer's login, the callbacks, the links   |
| Approved privacy policy and **terms of service** text (the terms page says "Waiting for approved content") | Raja, CA        | The two links in the app's settings              |
| Whether data deletion in 30 days may be promised                                                           | Raja, CA        | The data-deletion page                           |
| Support email address                                                                                      | Raja            | The app's settings, the text for the reviewer    |
| App icon, 1024 × 1024                                                                                      | Raja, Dev B     | The app's settings                               |
| One successful live call per permission, at most 30 days old (runbook 11)                                  | Dev A           | Submitting                                       |
| The nine recordings, and the reviewer's login                                                              | Dev A and Dev B | Submitting                                       |

## 2. Why we need each permission

The nine permissions of `META_PERMISSIONS`. The middle column is written to be pasted into Meta's form.

| Permission              | How we use it                                                                                                                                                                                                             | Screen that shows it                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `ads_management`        | A business builds a lead campaign in our wizard, and we create the campaign, ad set and ad in the ad account it connected, paused until its checks pass. The business can then pause it, resume it and change its budget. | Meta Ads → New campaign; the campaign's page (Pause, Resume, budget) |
| `ads_read`              | We read spend, impressions, reach, clicks and leads of the connected ad account once an hour, so the business sees its results and we can stop its campaigns at the monthly limit it set.                                 | Meta Ads dashboard; the campaign list                                |
| `business_management`   | We read the ID and name of the business portfolio the person chose, to show which business is connected and to list the ad accounts and Pages it shared. We do not change the portfolio.                                  | Settings → Connected accounts                                        |
| `pages_show_list`       | We list the Facebook Pages the person shared, so they can choose the Page their ads and lead forms belong to.                                                                                                             | Settings → Connected accounts                                        |
| `pages_read_engagement` | We read the name and details of the chosen Page, to show it in the ad preview and to check that it can be used for ads.                                                                                                   | Settings → Connected accounts; step 3 of the wizard (ad preview)     |
| `pages_manage_ads`      | We create lead forms on the business's Page, list the forms it already has, and run ads for that Page.                                                                                                                    | Meta Ads → Lead forms                                                |
| `pages_manage_metadata` | We subscribe the Page to the `leadgen` webhook, and end the subscription when the business switches it off or disconnects, so a new lead arrives within seconds.                                                          | Settings → Connected accounts (receiving leads from a Page)          |
| `leads_retrieval`       | When someone sends a lead form, we read that lead and add it to the business's own contacts, with the consent the person gave, so the business can call back.                                                             | Leads; the contact's page                                            |
| `instagram_basic`       | We read which Instagram account is linked to the Page and its username, so the business sees where its ads also appear. We do not read posts, messages or followers and do not publish.                                   | Settings → Connected accounts                                        |

Data handling, for the questions in the form:

- Tokens are encrypted (AES-256-GCM, one key per secret), are never shown and never written to logs.
- Leads belong to the business that received them. No other business can see them, and we do not sell or share them.
- The copy of a lead as Meta sent it is deleted after 30 days; the contact stays until the business deletes it.
- AI writes ad texts and explains numbers. It never receives leads or contacts.
- Service providers that hold data: **to be listed and approved with the privacy policy** (LEGAL).

## 3. The recordings

Meta's guide: 1080p or better, a browser no wider than 1440, no sound (reviewers do not listen), the whole sign-in from
signed out to signed in, and every requested permission shown. Meta's advice on one clip for all is not consistent, so
we record **one short clip per permission**, all from the same run. A permission without a clip is refused.

Before recording: English screens; a test business with an ad account, a Page, a linked Instagram account and no real
customers; the ad account's spending limit set in Meta; an image and Business Brain filled in; nothing private in other
tabs. Put a caption on each step with the name of the permission.

| Scene | What is shown                                                                                                                                                                     | Permissions                                                                          | State       |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------- |
| 1     | Sign in to Marketing OS. Settings → Connected accounts → Connect with Facebook. Meta's window: sign in, choose the portfolio, ad account, Page, Instagram account; approve        | all are asked for                                                                    | META        |
| 2     | Back in Connected accounts: portfolio, ad account with its checks, Page, Instagram username. Choose the defaults                                                                  | `business_management`, `pages_show_list`, `pages_read_engagement`, `instagram_basic` | READY, META |
| 3     | Switch on receiving leads for the Page                                                                                                                                            | `pages_manage_metadata`                                                              | READY, META |
| 4     | Meta Ads → Lead forms → new form: questions, privacy policy link, consent box, thank-you text. Create it. **Then show the form in Meta Business Suite**                           | `pages_manage_ads`                                                                   | READY, META |
| 5     | Meta Ads → New campaign: the six steps, AI texts, the checklist. Submit; an Editor's waits in Approvals and the Owner approves. **Then show the campaign in Ads Manager, paused** | `ads_management`                                                                     | READY, META |
| 6     | The campaign's page: Resume, change the budget, Pause. **Show each change in Ads Manager**                                                                                        | `ads_management`                                                                     | READY, META |
| 7     | Send a test lead with Meta's Lead Ads Testing Tool. It appears in Leads; open the contact with its consent                                                                        | `leads_retrieval`                                                                    | READY, META |
| 8     | The Meta Ads dashboard: spend, clicks, leads, cost per lead. **Show the same day in Ads Manager**                                                                                 | `ads_read`                                                                           | READY, META |
| 9     | Connected accounts → Disconnect. Remove the app in Facebook's settings → the data-deletion page with the request's code and status                                                | none: shows that access ends                                                         | READY, META |

A new ad account has no numbers for scene 8: record it after the controlled test has run for a day.

## 4. Instructions and login for the reviewer

Meta tests with its own Facebook accounts, and says not to send a personal login. The reviewer needs two things from us:

1. **A Marketing OS login:** a user made only for the review (`meta-review@<our domain>`, a long password, no second factor
   by phone), **Owner** of a business "App Review Test" with the Business Brain, an image and a lead form in place.
   Owner, because only an Owner connects accounts. Not a member of any other business.
2. **Something to connect:** the reviewer's Facebook account needs a Page and an ad account of its own. For a reviewer who
   has none, the business is already connected to our test Page and ad account, so scenes 3 to 8 can be followed without
   connecting.

Rules: the password goes only into Meta's form, never into the repository or a chat. Both publish switches stay **off** for this
business, so a reviewer cannot spend money: a submitted campaign shows "Publishing is switched off for this workspace"
and nothing reaches Meta. **Say this in the instructions**, and that scenes 5 and 6 show the whole flow. Change the
password and remove the user when the review is over.

Text to paste (fill in the brackets):

> Marketing OS helps a small business create Facebook lead ads, receive the leads and see the results.
>
> 1. Open [address] and sign in with [email] and [password].
> 2. Open the business "App Review Test". Settings → Connected accounts shows the connected ad account, Page and
>    Instagram account. To connect your own test account, choose Disconnect, then Connect with Facebook.
> 3. Meta Ads → Lead forms: create a form for the Page.
> 4. Meta Ads → New campaign: fill in the steps and press Submit. For your safety, publishing is switched off for this
>    business, so no ad is created and nothing is charged. The recordings for ads_management show the campaign in Ads Manager.
> 5. Send a lead for the form with your Lead Ads Testing Tool. It appears under Leads.
> 6. Meta Ads shows the numbers of the connected ad account.
> 7. Settings → Connected accounts → Disconnect ends our access and deletes the token.
>
> Questions: [support email].

If Meta asks to see a campaign being created by the reviewer, switch publishing on for this one business with a **sandbox**
ad account connected, and off again afterwards (runbook, section 11).

## 5. Links that must be live

Each opens without signing in, in a private window, on a computer and a phone.

| Link                      | Address on our side                                                                      | State                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Privacy policy            | `/privacy`                                                                               | The page is READY; the text is a placeholder. **LEGAL: Raja and CA** (`docs/developer-b/legal-content-checklist.md`) |
| Terms of service          | `/terms`                                                                                 | The page is READY and says it waits for approved content. **LEGAL: the text waits for Raja and CA**                  |
| Data deletion             | callback `POST /api/v1/connections/meta/data-deletion`; people see `/meta/data-deletion` | READY; the 30 days it promises are LEGAL                                                                             |
| App removed (deauthorise) | callback of `D23`                                                                        | READY                                                                                                                |
| Support contact           | platform setting `support.email`                                                         | The address waits for Raja                                                                                           |
| App icon, 1024 × 1024     | none                                                                                     | Raja, Dev B                                                                                                          |

## 6. Marketing API access tier

A separate request, besides the permissions. Meta has renamed the tiers: **Limited** (given at once, for development, few calls)
and **Full** (many more calls).

- **What Meta asks for Full:** App Review, at least **500** successful Marketing API calls in the last 15 days, and errors below
  **15 %** of the last 500. Some older pages still say 1,500 calls and 10 %.
- **Where we stand:** one ad account with a running campaign makes about 486 calls a day (D30, D31). A test campaign that
  runs for two or three days is enough for the 500, if Meta counts these calls as we do.
- **The Limited tier may be too small for hourly numbers.** Meta gives it a score of 60 against 9,000 for Full. If the
  controlled test reaches the limit, our calls wait and the numbers come late; nothing breaks. Write down the usage headers.
- **Errors count:** do not practise with calls that we know will fail in the 15 days before the request.
- **Reason to give:** "Marketing OS manages lead campaigns for small businesses in their own ad accounts. It reads each
  account's results once an hour, to show them and to stop campaigns at the monthly limit the business set."

## 7. After the review

- Approved: switch the app to Live. Outside clients can connect only from then on.
- A permission refused: Meta says why, permission by permission. Fix, record that clip again, submit again.
- **Until then only people with a role on our Meta app can connect**, which is enough for GrowSpark.

## Sources

- [Screen recordings](https://developers.facebook.com/docs/app-review/submission-guide/screen-recordings)
- [App Review submission walkthrough](https://developers.facebook.com/documentation/resp-plat-initiatives/individual-processes/app-review/submission-guide)
- [Marketing API authorisation and access tiers](https://developers.facebook.com/documentation/ads-commerce/marketing-api/get-started/authorization)
- [Marketing API rate limiting](https://developers.facebook.com/documentation/ads-commerce/marketing-api/overview/rate-limiting.md)
- [Permissions reference](https://developers.facebook.com/docs/permissions)
