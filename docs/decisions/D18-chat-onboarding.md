# D18: Chat onboarding, website scan and the empty dashboard

**Status:** Decided, 18 Dec 2026 (Week 2, day 8). The question list, its order and the budget ranges:
**approved by Raja, 30 Dec 2026**, with the differences listed at the end. The exact question texts and the
other chip lists are still draft wording (data in the contract: changing them needs no code). This is the Week 2 Backend Plan's decision "D9" (chat decided by Raja on 14 Dec; V1 plan 3.8).

**Contract:** `packages/contracts/src/shared/onboarding.ts`, `dashboard.ts`, `brain-sources.ts`.
**Extended by:** D42 (30 Dec 2026): suggested choice, Write with AI, "We found X — correct?". Item 4's "three places only" is now five.

## Decision

1. **Onboarding is a scripted chat, not a form wizard.** One question at a time; the questions are
   data (`ONBOARDING_QUESTIONS`: id, kind, prompt, short label, Brain field, required, options,
   limits, suggestions). Kinds: `plain`, `url`, `choice` (chips, one or several), `describing` (3–4
   suggestions).
2. **Order** (the Week 2 plan's D9 order, plus city, "what makes you different" and phone from V1
   plan 3.8, about 12–14 questions): business name → website (scan starts) → Instagram (only when
   the website was skipped) → industry → city → description → what you sell → what makes you
   different → customers → areas served → main goal → tone → languages → monthly ad budget → phone →
   summary card → finish → connect accounts (optional) → dashboard. The confirm card appears when
   the scan is ready.
3. **Progress lives on the server.** Each answer is saved into the Brain as accepted at once; answer,
   skip and back return the new state. Required to finish: business name, industry, description,
   main goal (409 `required_missing`). Finish does not need the scan card confirmed. After finish,
   answers are edited in the Business Brain.
4. **AI in three places only** (suggestions, website scan, one follow-up per describing question).
   Suggestions are synchronous and fall back to the industry starter pack when AI is down, the
   allowance is reached or the user is rate-limited. Onboarding never shows a cost notice and never
   returns `AI_CONFIRM_REQUIRED` or `AI_ALLOWANCE_REACHED`; the work is still counted in credits.
   Tasks: `onboarding.suggest` (light), `brain.scan` (medium), `brain.extract` (brochure, medium).
5. **Website scan:** started by the website answer; a new URL cancels the running scan. State in the
   onboarding response (no percentage); card from `GET …/onboarding/scan`; confirm saves ticked or
   edited items as accepted. A failed scan can be retried, at most 3 scans per onboarding.
6. **Roles:** answering, skipping, finishing and confirming need `drafts.write` (Owner, Admin,
   Editor); every member can read. Viewers see the dashboard, not the chat.
7. **Empty dashboard:** `GET …/dashboard/summary` returns zeros (money in the business currency),
   `hasActivity: false`, and ordered next steps, each with the permission it needs.

## Day 10 implementation (19 Dec 2026)

Choices made while building, inside this decision and the Week 2 plan (no new decision record):

1. **Storage:** `business_onboarding` (`a-onboarding.prisma`), one row per business. It holds the
   current question, how each answer was given, skips, the open follow-up, the questions that
   already had one, and the scan count. The answer values live in the Brain. CASCADE from
   businesses (D11: progress, not history; the activity log keeps the history). It is written in
   the same serializable transaction as the Brain.
2. **The follow-up** is its own light AI task, `onboarding.follow_up` (1 credit, seeded as data
   next to `onboarding.suggest`), so usage shows what it was for.
   - It is asked when a describing answer has fewer than 6 words (`ONBOARDING_FOLLOW_UP_MIN_WORDS`).
   - When the AI cannot run, the question's own `followUpPrompt` is used, so the chat behaves the
     same with AI down.
   - The AI call runs before the transaction, never inside it.
3. **Suggestions fall back** to `ONBOARDING_STARTER_PACK` (contracts; data, Raja to confirm),
   chosen by the Brain's industry (`other` when not answered yet). This happens on any AI error and
   when the answer does not fit twice.
4. **Scans:** at most 3 per onboarding, counting new addresses as well as retries, to bound cost.
   - The same address again keeps the scan.
   - A new address removes the old scan (the card goes with it), and its jobs then find no scan
     and stop.
   - A fourth address is saved without a scan.
5. **Finish** checks the required Brain fields, so a value confirmed from the website card counts.
6. **A typed answer supersedes** the field's pending AI draft, as a hand edit in the Brain does.
7. **Activity entries:** `onboarding.answered`, `onboarding.skipped`, `onboarding.back`,
   `onboarding.finished`, `brain.scan_started` and `brain.found_items_confirmed` (rule 18).
8. **Instagram** also takes a handle (`@name` or `name`). The website answer gets `https://` when it
   has no scheme.
9. **Next steps:** `connect_facebook` stays `done: false` until the Meta connection exists (day 13).
   The metrics stay 0 and `hasActivity` stays false until contacts, leads and spend exist.

## Approved by Raja, 30 Dec 2026

In this order: business name; website link; industry; how you describe your business; what you sell; who your customers are and which
areas you serve; main goal; tone and languages; monthly ad budget (ranges from under ₹10,000 to over ₹1,00,000); summary card; connect
accounts (optional); dashboard.

What we have stored differs in these points. Nothing was changed; each needs a yes or no from Raja:

| Stored today (`ONBOARDING_QUESTIONS`, `AD_BUDGET_OPTIONS`)               | Approved list                    |
| ------------------------------------------------------------------------ | -------------------------------- |
| Instagram link, asked only when there is no website                      | not in it                        |
| City, after industry                                                     | not in it                        |
| "What makes you different", after what you sell                          | not in it                        |
| Phone number, after the ad budget                                        | not in it                        |
| Customers and areas served are two questions; so are tone and languages  | named together: one step or two? |
| Budget: two more answers, "No ads yet" (first) and "Not sure yet" (last) | under ₹10,000 to over ₹1,00,000  |

The rest is the same: the order of the approved questions, and the five budget ranges (under ₹10,000; ₹10,000 – ₹25,000;
₹25,000 – ₹50,000; ₹50,000 – ₹1,00,000; over ₹1,00,000).

## Open (product, Raja)

- The differences above.
- Wording of every question and the chip options (industry, goal, tone, languages, areas served).
- Wording of the industry starter pack (`ONBOARDING_STARTER_PACK`) and of the four fallback
  follow-ups (`followUpPrompt`), added on day 10 as draft data.
