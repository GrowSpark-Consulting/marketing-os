# D42: More help in the onboarding chat

**Date:** 30 Dec 2026 (Week 7). **Plan:** V1 3.8, 3.9. **Extends:** D18 (the chat), D14 (AI).
**Code:** `packages/contracts/src/shared/onboarding.ts`, `packages/ai/src/onboarding.ts`, `apps/api/src/routes/onboarding.ts`.

The questions and their order stay as they are (D18).

## Decision

1. **Plain questions** (name, phone, city) are typed. No AI.
2. **Choice questions** get one suggested choice with a short reason (`GET …/onboarding/suggested-choice/{questionId}`, light task
   `onboarding.choice`), from the answers so far and the website.
   - It is shown as "Suggested" and never selected for the user.
   - No AI, or too little known: no suggestion. That is not an error.
   - The ad budget is never the AI's guess. It comes from our starting point per industry (`ONBOARDING_BUDGET_STARTER`); without
     an industry there is none. The website scan does not look for a budget.
3. **Describing questions** keep their 3–4 suggestions and get Write with AI on the user's own draft
   (`POST …/onboarding/answers/{questionId}/write`, medium task `onboarding.write`, no cost notice).
   - It uses the draft, the answers so far and what is accepted in the Business Brain (so website facts only once confirmed).
     Never the raw website text.
   - A text with a number or link that is in none of these is thrown away.
   - It saves nothing. The text becomes an answer when the user sends it.
   - AI not available: `text: null` and the starter pack's suggestions.
4. **Already known:** when the Brain has a value for the current question that was not given in the chat, the state's `found` holds
   it and the chat asks "We found X — correct?".
   - Yes is an ordinary answer with `given: suggestion`; it does not get a follow-up question, however short it is.
   - A value the AI was unsure of on the website has `confidence: low` ("Please check"), unless the user changed it on the card.
   - Values of a website card that nobody confirmed are never used.
5. The one follow-up question for a short answer stays as it was.

6. **Vague answers** (Week 8). A describing answer gets a follow-up question when it has fewer than 6 words, or when the AI finds that
   almost any business could have said it: no concrete product or service, customer, place or fact.
   - One light call (`onboarding.follow_up`) both decides and writes the question. In doubt the answer is good.
   - At most one follow-up per question. An answer that already had one, a confirmed "We found X" and our own suggestion taken
     unchanged are not checked.
   - No AI: only the number of words counts.

## The audit against V1 3.8 and 3.9

| Plan                                                               | Before                     | Now                |
| ------------------------------------------------------------------ | -------------------------- | ------------------ |
| One question at a time, progress, skip, back, resume, summary card | there                      | there              |
| 3–4 suggestions on describing questions, starter pack without AI   | there                      | there              |
| One follow-up for a vague answer                                   | there (fewer than 6 words) | also by AI (5)     |
| Website scan with one confirm card, unsure items marked, checks    | there                      | there              |
| Every choice offers an AI suggestion with its reason (3.9)         | missing                    | there              |
| Every text field has Write with AI, in the tone and language (3.9) | only in the Business Brain | describing answers |
| Not asking again what the website already told us                  | missing                    | there              |
| No website: read the business from its Instagram link              | link is saved only         | the same (below)   |

## Open

- Raja: the budget starting points per industry and the sentence shown with them are drafts.
- The Instagram page is read only after Connect with Facebook (D18).
