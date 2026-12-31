# Week 7: what Developer B can call

Branch `week-7-lead-response`. Contracts: `packages/contracts/src/shared/`. Decisions: D42 (onboarding), D43 (event consumers), D44
(instant reply and reminders).

## 1. New enum values: add them to your screens first

| Where                    | New value                    | Show as                                                                                         |
| ------------------------ | ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `NOTIFICATION_TYPES`     | `lead.call_reminder`         | like `lead.new`; opens the contact                                                              |
| `CONTACT_TIMELINE_TYPES` | `lead.reply_sent`            | "Instant reply sent on WhatsApp / by email"; data `{ leadId, channel }`                         |
| `ACTIVITY_ACTIONS`       | `contact.lead_reply_sent`    | "Instant reply sent"; metadata `{ leadId, channel, firstAttemptMs }`                            |
| `ACTIVITY_ACTIONS`       | `contact.lead_reply_skipped` | "No instant reply"; metadata `{ leadId, reasons: { whatsapp?, email? } }`, reasons in section 3 |

## 2. Onboarding chat (D42)

No existing field or enum changed. The state has one new optional field, `found`.

**Suggested choice**, when a choice question opens:

```
GET /api/v1/businesses/{businessId}/onboarding/suggested-choice/{questionId}
→ { "questionId": "industry", "suggestion": { "value": "clinic_health", "reason": "…", "from": "ai" } }
→ { "questionId": "industry", "suggestion": null }        // nothing to suggest: show the plain chips, no message
```

- Mark the chip as "Suggested" and show `reason` under it. **Never select it for the user.** `value` is a list for questions with
  several chips.
- Do not wait for it: show the chips at once and add the mark when the answer is there.
- The user taps it: `POST …/onboarding/answers` with `given: "suggestion"`.

**Write with AI**, on what the user typed for a describing question:

```
POST /api/v1/businesses/{businessId}/onboarding/answers/{questionId}/write      (Idempotency-Key)
{ "draft": "we fix teeth", "instruction": "in Tamil" }                          // instruction is optional
→ { "questionId": "description", "text": "…", "suggestions": [] }
→ { "questionId": "description", "text": null, "suggestions": ["…", "…"] }      // AI not available
```

- Nothing is saved. Show `text` as a suggestion next to the draft. "Use this" sends it with `POST …/onboarding/answers`,
  `given: "suggestion"`, or `"suggestion_edited"` when the user changed it.
- `text: null`: keep the user's draft and show `suggestions`. Never an error screen.
- No cost notice in the chat.

**"We found X — correct?"**

```
state.found = { "questionId": "city", "value": "Chennai", "confidence": "high", "source": "website" }   // or null
```

- When `found.questionId` is the current question, show "We found Chennai — correct?" with Yes and Edit instead of the question.
- `confidence: "low"`: add "Please check".
- Yes: `POST …/onboarding/answers` with `value` unchanged and `given: "suggestion"`. After an edit: `"suggestion_edited"`.
- After `POST …/onboarding/scan/confirm`, load the state again: only then does it hold what the user confirmed on the website card.

## 3. The instant reply: you only send (D44)

You do not consume `lead.received`. We take the event, check whether the contact may get a message, try WhatsApp and then email,
and write the timeline, the log and the reply time. Your module gives us a sender per channel:

```ts
import type { LeadReplySender } from '@marketing-os/gateway';

export const whatsappLeadReply: LeadReplySender = {
  channel: 'whatsapp',
  // An approved template for the instant reply exists and the WhatsApp account can send now.
  hasApprovedTemplate: async (ctx) => { … },
  send: async (ctx, { contactId, leadId, idempotencyKey }) => {
    // Read the contact by ID, fill in the template, send.
    return { status: 'sent', messageId }; // the provider's ID, or null
    // The number is not on WhatsApp: return { status: 'undeliverable' }, and we try email.
  },
};
```

Register it, one line in `apps/worker/src/lead-reply-senders.ts` (you may edit this file):

```ts
export const leadReplySenders: readonly LeadReplySender[] = [whatsappLeadReply];
```

If your sender needs something from `server.ts`, make it a function there and tell me.

**Your three promises**

1. **Send once per `idempotencyKey`.** Store the key with a unique index `(business_id, idempotency_key)` before you call the
   provider. Asked again with the same key after a send: return the first result.
2. **Throw only when nothing was sent.** Then we ask again later with the same key (5 s, 15 s, 1 min, …). If you cannot know (a
   timeout), find out first, or return `sent`. A message too few is better than two.
3. **Be quick.** The target is one minute from the lead to the first try, and `hasApprovedTemplate` counts too: read your own
   table, do not call the provider.

Not yours: consent, the 24-hour rule, the AI pause, the timeline entry `lead.reply_sent`, the activity log. If your module writes
its own timeline entry for every message it sends, leave it out for this one.

**Ask yourself whether a contact would get one**, for example for a hint on a screen:

```ts
import { createLeadReplies } from '@marketing-os/gateway';

const leadReply = createLeadReplies({ platform: database.platform, senders: [whatsappLeadReply] });
await leadReply.checkEligibility(ctx, { contactId, channel: 'whatsapp' });
// → { eligible: true, reason: null } or { eligible: false, reason }
```

It sends and writes nothing. `ctx` must be the current context. The first reason that applies:

| `reason`               | Meaning                                                                        |
| ---------------------- | ------------------------------------------------------------------------------ |
| `not_found`            | No such contact in this business, deleted, or being erased                     |
| `no_phone`, `no_email` | Nothing to send to                                                             |
| `no_consent`           | Never given for this channel                                                   |
| `withdrawn`            | Given and taken back                                                           |
| `ai_paused`            | An Owner paused AI and instant replies are off the list (they are on it today) |
| `needs_approval`       | The approval policy does not let it run by itself                              |
| `replied_recently`     | The person got an instant reply in the last 24 hours                           |
| `no_sender`            | No module sends on this channel yet                                            |
| `no_template`          | Your `hasApprovedTemplate` said no                                             |

In the log you also find `undeliverable` and `too_late` (the lead is more than 24 hours old).

**Test without WhatsApp:** `fakeLeadReplySender('whatsapp')` from `@marketing-os/gateway/testing` keeps what it was asked to send. See
`packages/gateway/src/lead-response.integration.test.ts`, which goes from a website form to the reply.

## 4. The team's reminders

- `lead.new` now comes for every lead with a contact, website forms included. Members never get two for one lead, **as long as your
  form module keeps the key** from `week-4-contract-answers.md`: `lead.new:{submissionId}`. You may keep writing yours (it can name
  the form) or drop it. For a form with no usable phone or email (`no_contact`) there is no event, so only yours tells the team.
- `lead.call_reminder` comes once when the contact is still New after 2 hours. Changing the lead's status on the
  contact stops it. Nothing to build besides the new type.
- Since Week 8 the reminder waits for the opening hours (quiet hours, D44).

**The settings** (Week 8) are ready for a screen:

```
GET   /api/v1/businesses/{businessId}/lead-response/settings          any member
PATCH /api/v1/businesses/{businessId}/lead-response/settings          Owner, Admin; send only what changes
→ { "replyAgainAfterHours": 24, "remindAfterHours": 2, "quietHours": true }
```

| Field                  | Meaning                                                                                  | Allowed          |
| ---------------------- | ---------------------------------------------------------------------------------------- | ---------------- |
| `replyAgainAfterHours` | One contact gets at most one instant reply in this many hours                            | 1 to 720         |
| `remindAfterHours`     | Remind the team when a lead is still New after this many hours; `null`: never            | 1 to 168, `null` |
| `quietHours`           | Reminders wait for the opening hours in the Business Brain; without hours, nothing waits | `true`, `false`  |

New in `ACTIVITY_ACTIONS`: `contacts.lead_response_changed` (module `contacts`), metadata `{ changes: { <field>: { from, to } } }`.

## 5. Your own consumers later (automations, Week 8)

`docs/events/README.md`, "Consumers". A repeat, retries and unknown versions are taken care of; your work must be safe to repeat.
