# D44: The instant reply to a new lead, and the team's reminders

**Date:** 30 Dec 2026 (Week 7). **Plan:** V1 3.1 (P0), 3.3, 9.6, 9.7. **Extends:** D19 (consent), D39 (policy), D41 (AI pause), D43 (events).
**Code:** `packages/gateway/src/lead-reply.ts`, `lead-alerts.ts`; table `lead_replies`. **For Developer B:** `docs/api/week-7-contract-answers.md`.

## Decision

1. **We decide, the messaging modules send.** Whether, when and on which channel is decided here. A module registers one sender
   per channel. Without any sender nothing is tried, and a sender added later does not answer older leads.
2. **When a contact gets one:** the contact exists and is not being erased, consent for that channel, the approval policy and the
   AI pause allow it, no instant reply in the last 24 hours, and an approved template.
3. **WhatsApp first, then email.** Email is used when WhatsApp is not possible: no phone, no consent, no template, or the number
   cannot be reached. An outage of WhatsApp is not a reason for email: we try WhatsApp again (D43).
4. **One per lead, one per person in 24 hours**, on whatever channel (setting `lead_reply.returning_contact`). Two leads of one
   person at the same moment get one reply: the row is taken in a serializable transaction before anything is sent.
5. **Never twice.** Each try carries the same idempotency key, and the sender must send once per key. We cannot promise this
   alone: if our process stops right after the message left, only the sender knows.
6. **Not after 24 hours.** A lead that waited that long, for example in a long outage, gets no "instant" reply.
7. **The time to the first try** is stored with the lead's row. It counts from when Marketing OS stored the lead. The target is
   60 seconds (V1 3.1). `pnpm events:failed --business <id>` shows the median and how many were in time.
8. **It is not an AI action.** An approved template goes out unchanged, so it goes on while an Owner has paused AI. It does not
   run through `gateway.execute`, which is for what a person or the AI asks for. It checks the same data: the policy row
   `lead.instant_reply` for the system, and the list of what goes on during a pause.
9. **The team is told apart from the reply:** also when no message was possible. Owners and Admins get `lead.new` once per lead,
   and `lead.call_reminder` once when the contact's status is still New after 2 hours (setting `lead_reply.follow_up_reminder`,
   `null` turns it off). Changing the status stops it.
10. **Quiet hours** (Week 8, on by default, setting `lead_reply.quiet_hours`). A reminder that would come while the business is closed
    waits for its next opening time: the opening hours of the Business Brain, in the business's timezone. Looked at when the
    reminder is due, so changed hours count. No opening hours, or closed every day: it comes as planned. `lead.new` and the reply
    to the customer never wait.
11. **The settings** are read and changed at `…/lead-response/settings` (everyone reads; Owner and Admin change; every change is in
    the activity log as `contacts.lead_response_changed`).

## Erasing a contact

"Delete my data" removes the contact's `lead_replies` rows. The activity log keeps IDs, the channel and the reasons.

## Open

- Raja: 24 hours between instant replies to one person, and 2 hours until the reminder.
- The settings have no screen yet.
- "The assigned member" comes when leads can be assigned; until then Owners and Admins.
- The time a lead needs to reach us from Meta is not in the measured time.
