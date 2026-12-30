# D40: Actions of the coming modules, and "approve plans, not items"

**Date:** 29 Dec 2026 (Week 6); broadcasts are confirmed first since 30 Dec 2026. **Plan:** V1 9.7. **Extends:** D33 (websites), D35 (segments), D39 (policy).
**Code:** `packages/gateway/src/module-actions.ts`, `approved-plans.ts`; contract `shared/module-actions.ts`.

## Module actions

1. Seven actions are registered before their modules exist: `whatsapp.broadcast`, `email.broadcast`,
   `social.post.publish_live_change`, `social.content_plan.approve`, `blog.topic_plan.approve`, `automation.activate`,
   `automation.ai_edit`. Until a module is connected its actions answer 503, so nothing is queued that nobody handles.
2. A module gives the facts to decide on and a handler for the job. Who may, what waits and what is checked again on approve
   stays in the gateway.
3. Every request names the `version` that was on the screen. A record that changed since is refused (409 `draft_changed`); an
   approval that waited for it is closed as `stale` and the person who asked is told.
4. A broadcast names a snapshot of its segment (`recipientSnapshot`, D35). The people who were approved are the people who get
   it, less those who withdrew consent since.

### Broadcasts by an Owner or Admin (30 Dec 2026)

- `whatsapp.broadcast` and `email.broadcast` use the confirmation flow of D33. The first call answers 409 `confirmation_required`
  with `details.summary` (`broadcastSummarySchema`); it runs only with `confirm: true` and the `summaryVersion` of that summary.
- The summary: the segment's name and the number of recipients (both from the snapshot, D35), the channel, the estimated cost and
  the send time. If any of it changes, or the broadcast's version does, the person is asked again.
- **The module supplies the estimated cost and the send time** in its facts (`BroadcastFacts.cost`, `sendAt`). Both must be given:
  `cost: null` means that sending costs nothing, `sendAt: null` that it goes out at once. A cost that cannot be estimated is a
  `notReadyReason`, because the Autopilot spend limit is compared with it.
- An Editor's broadcast and the AI's wait in the inbox, also with a confirmation; on Autopilot the AI's runs within its limits.

## Plan approvals

5. Approving a plan records its version, its first and last day (in the business's timezone) and how many items may go out
   (`approved_plans`). One approval per plan is in force; approving a changed plan replaces it and starts a new count.
6. `gateway.isCoveredByApprovedPlan` says whether an item may go out without its own approval. Not covered when:
   - the plan was never approved, or changed since (`plan_not_approved`, `plan_changed`);
   - the item is planned for another day, or the number is used up (`outside_dates`, `too_many_items`);
   - its content changed in a way that counts (`content_changed`);
   - the policy table does not let this actor publish planned items, e.g. the AI on Manual (`needs_approval`).
7. A covered item takes one of the places, in the module's own transaction. The approval row is locked, so two items cannot
   both take the last place. Asking again for the same item takes no second one.
8. Which changes count is a setting (`approvals.material_changes`). By default a corrected typo and another hour do not
   count; rewritten or AI-generated text, another picture, link, offer or channel do.
9. The AI never approves a plan, on any autonomy level.

## Consequences

- The gateway cannot see a post's text. A module must report every change honestly in `changes`.
- A social post that is not covered asks with `social.post.publish_live_change`. There is no such action for a single blog
  post: the blog plan is approved again.
