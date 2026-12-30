# Week 6: what Developer B can call

Branch `week-6-approvals-website-infra`. Contracts: `packages/contracts/src/shared/`. Decisions: D38 (web addresses), D39
(approval policy), D40 (module actions, plans), D41 (AI pause, notifications).

## 1. Web addresses: one business per domain (D38)

From `@marketing-os/gateway`:

```ts
// The address now belongs to this business. Again for the same business: fine, `siteId` is updated.
// Somebody else has it: ConflictError 409, details { reason: 'domain_taken' }. Pass it on as it is.
await claimDomain(ctx, domain, siteId, tx?); // → { domain, siteId, status: 'claimed' | 'live' }

// Your go-live job, once DNS and the certificate work: visitors may see the website.
await markDomainLive(ctx, domain, tx?);

// The customer removes the address. Safe to repeat.
await releaseDomain(ctx, domain, tx?); // → true: it was ours and is free now
```

- `domain` may be typed in any way (`Shop.Example.com.`, `bücher.example`). It is stored in one form and returned in it:
  keep that one. Not a domain name: `ValidationError` (400).
- Claim **after** the ownership check. A claim alone proves nothing, and it keeps the real owner out.
- `domain.go_live` claims for you when the action is queued; its `DomainGoLiveFacts` now has `siteId`.
- Pass `tx` to do it in the same transaction as your own rows.

## 2. From a host name to the business

```ts
import { createSiteHostStore } from '@marketing-os/db/site-hosts'; // apps/api and apps/worker only
await createSiteHostStore(database).resolveBusinessByHost(host); // → { businessId, siteId } | null
```

`null` for everything that must not be shown: unknown, released, not live yet, or a business that is being deleted. Answer 404.
In the API it is `deps.siteHosts`.

## 3. When a business is locked or kept

`BusinessLockHook` from `@marketing-os/gateway`; see `docs/api/business-deletion.md`.

## 4. Your actions are registered

Constants, inputs and types: `shared/module-actions.ts`. Until you connect a module its actions answer 503.

| Action                            | Input                                             | Approval                                                    |
| --------------------------------- | ------------------------------------------------- | ----------------------------------------------------------- |
| `whatsapp.broadcast`              | `{ broadcastId, version, snapshotId }`            | Owner and Admin confirm a summary first; Editor and AI wait |
| `email.broadcast`                 | the same                                          | the same                                                    |
| `social.post.publish_live_change` | `{ postId, version }`                             | Editor and AI wait. Also for one post outside its plan      |
| `social.content_plan.approve`     | `{ planId, version, startsOn, endsOn, maxItems }` | Editor and AI wait; the AI always                           |
| `blog.topic_plan.approve`         | the same                                          | the same                                                    |
| `automation.activate`             | `{ automationId, version }`                       | Editor and AI wait                                          |
| `automation.ai_edit`              | the same                                          | the same                                                    |

Your route, with the user's click:

```ts
const result = await deps.gateway.execute({ type: WHATSAPP_BROADCAST_ACTION, input, reason: null });
// { outcome: 'queued', jobId, … } or { outcome: 'pending_approval', approvalId, … }
```

Connect a module (one line in `apps/api/src/server.ts`: `modules` of `apiActionRegistry`):

```ts
import { moduleActionJobs, type ActionModule } from '@marketing-os/gateway';

const whatsappBroadcasts: ActionModule<BroadcastInput> = {
  // In the current business. null → 404. Also null when `snapshotId` is not the one of this broadcast.
  facts: async ({ broadcastId, snapshotId }) => ({
    version, // now; a different one than in the input → 409 `draft_changed`
    title: 'Send the broadcast “Diwali offer”',
    summary: '…',
    details: [{ label: 'Template', value: 'diwali_2026' }], // no message text, no contacts
    notReadyReason: null, // or a sentence → 409 `not_ready`
    cost: { amountMinor: 45_000, currency: 'INR' }, // the estimated cost; required for a broadcast, see below
    sendAt: new Date('2027-01-10T04:30:00Z'), // only a broadcast, required there; null: right away
  }),
  // In the transaction that queues the job. Mark your record where its version is still `input.version`; throw if not.
  onQueued: async (tx, input, jobId, allowed) => {},
  onApprovalRequested: async (tx, input, { approvalId }) => {},
};

// The worker: the job has the action's name and input, plus approvalId when it was approved in the inbox.
defineJob(moduleActionJobs['whatsapp.broadcast'], async ({ payload, ctx }) => { … });
```

- `version` goes up with every change of the record. A request that waits when it changes is closed (`stale`).
- Do not copy the approval's status to your record: read the approval by its ID (rejected, cancelled and expired are there).

### Broadcasts: the list of people (`recipientSnapshot`)

```ts
const snapshot = await segments.snapshot(ctx, { segmentId, channel: 'whatsapp' }); // before execute
// input.snapshotId = snapshot.id. The gateway shows "Will be sent to N contacts" and refuses an empty list.
for await (const batch of segments.snapshotRecipients(ctx, payload.snapshotId)) { … } // in the job
```

`snapshotRecipients` leaves out who withdrew consent since. Never send to a list of your own.

### Broadcasts: an Owner or Admin confirms first (30 Dec 2026)

The same flow as publishing a website (week 5, section 1). Your route takes the same two optional fields and passes them on:

```ts
const body = z.strictObject({ version: …, ...goLiveConfirmationFields }); // confirm?: true, summaryVersion?: string
await deps.gateway.execute({ type: WHATSAPP_BROADCAST_ACTION, input, reason: null, confirm, summaryVersion });
```

1. The first call answers 409 with `details.reason === 'confirmation_required'`. Read `details.summary` with `broadcastSummarySchema`:

   | Field           | What                                                                              | From              |
   | --------------- | --------------------------------------------------------------------------------- | ----------------- |
   | `version`       | send it back as `summaryVersion`                                                  | the gateway       |
   | `action`        | `whatsapp.broadcast` or `email.broadcast`                                         | the gateway       |
   | `segmentName`   | the segment                                                                       | the snapshot      |
   | `recipients`    | how many people are on the list                                                   | the snapshot      |
   | `channel`       | `whatsapp` or `email`                                                             | the snapshot      |
   | `estimatedCost` | `{ amountMinor, currency }`, or `null`: sending costs nothing                     | **your `cost`**   |
   | `sendAt`        | when it goes out (UTC; show it in the business's timezone), or `null`: right away | **your `sendAt`** |

2. Show it. On "Send", repeat the request with `confirm: true` and `summaryVersion: summary.version`. It is queued.
3. 409 `confirmation_required` again: something changed in between. Show the new summary.

An Editor and the AI never get this 409: theirs waits in the inbox (`pending_approval`).

**You supply the estimated cost**, in `facts` (`BroadcastFacts`):

- `cost`: what sending to everybody on the snapshot will cost the business, as an integer in minor units with its currency (₹450.00 is
  `{ amountMinor: 45_000, currency: 'INR' }`). Work it out from the snapshot's `recipients` and the price per message.
- `cost: null` only when sending costs nothing. If you cannot estimate it now, set `notReadyReason` instead: on Autopilot the AI's spend
  limit is compared with this number.
- Return the same numbers for the same broadcast. A cost that moves between two calls makes the person confirm again.
- The approver of an Editor's broadcast sees the same number in the inbox, as "Estimated cost".

## 5. Approve plans, not items

`social.content_plan.approve` and `blog.topic_plan.approve` record the approved version, days and number of items. Right before
you publish or schedule an item:

```ts
const answer = await gateway.isCoveredByApprovedPlan(
  ctx,
  { kind: 'social_content', planId, version }, // or 'blog_topics'; the plan's version now
  { itemId: post.id, publishAt: post.publishAt, changes: ['typo_fixed'] },
  { tx }, // optional: your transaction
);
// { covered: true } → go on. { covered: false, reason } → it needs its own approval.
```

- `changes`: everything that happened to the item's content since the plan was approved (`PLAN_ITEM_CHANGES`), `[]` if nothing.
  You must report these honestly: the gateway cannot see the text.
- `covered: true` takes one of the plan's places. The same item again takes no second one. For a screen that only shows it:
  `{ reserve: false }`.
- `reason`: `needs_approval`, `plan_not_approved`, `plan_changed`, `outside_dates`, `too_many_items`, `content_changed`.
- The plan's `version` goes up when items are added or moved to another day, not when the text of one post is edited.
- `maxItems`: how many are still to go out. A changed plan that is approved again starts a new count.
- Not covered: a social post asks with `social.post.publish_live_change`; for a blog post, approve the plan again.

## 6. Autonomy and limits: a settings screen

`GET …/autonomy` (any member) and `PATCH …/autonomy` (Owner, Admin): `autonomyLevel`, `limits`, `approvalExpiryHours`,
`materialChanges`, and `policy`: the rules, one row per action with a label, for a "what needs approval" screen. Send only what
changes; `null` turns a limit off. `GET /businesses/{id}` still shows the level; it is changed only here.

**Changed behaviour, budgets (30 Dec 2026):**

- A raise by an Editor needs no approval only within **both** `budgetChangePercentPerDay` (20) **and** `budgetChangePerDay` (₹2,000), counted
  from the budget at the start of the day. Above either one: `pendingApproval`, as before.
- A cut by a person never needs approval, however large. The AI's cuts wait on Assist.
- Owners and Admins change it directly.

`limits` has both numbers. There is no limit for an Editor's broadcasts: they always wait.

## 7. The Owner's AI switch

`GET …/ai/pause` (any member) → `{ pausedByOwner: { since, by } | null, pausedByPlatform, keepsRunning: string[] }`.
`PUT …/ai/pause` `{ paused }` → the same. Owner only: permission `ai.pause`, no new sign-in.

- Every AI feature then answers 409 `CONFLICT`, reason `ai_paused_by_owner`. Show "AI is paused by …", not "try again".
- A queued AI job fails with `CONFLICT`. It is not repeated.
- The usage card has a new optional field `aiPausedByOwner`. `aiPaused` still means our own pause.

## 8. Notifications and emails

- The gateway sends `broadcast.waiting`, `broadcast.approved` and `plan.approved` itself, in place of `approval.requested` and
  `approval.decided`. Rejected and expired stay `approval.decided`.
- You send `post.published` with `notifyUsers` or `notifyRoles`, and the failures with:

```ts
await notifyFailure(tx, {
  type: 'broadcast.failed', // or 'post.failed'
  title: 'A broadcast could not be sent',
  body: 'WhatsApp did not accept the template.', // no contacts, no message text
  path: `/broadcasts/${id}`,
  entity: { type: 'broadcast', id },
  requestedByUserId,
});
```

It tells Owners, Admins and who asked, and emails those who chose it. Call it once, where you mark the record as failed.

- `GET` / `PATCH …/notifications/preferences` `{ email: { approvalsPending, failures } }`: the signed-in member's own choice.

## 9. Activity log

`GET …/activity?module=…` (`ACTIVITY_MODULES`: business, team, connections, ai, approvals, brain, contacts, meta_ads, website,
messaging, social, blog, automation, media, scheduled_tasks), together with the filters that were there. It also finds the
approvals and refusals of that part. Name your entries `broadcast.…`, `social.…`, `post.…`, `blog.…`, `automation.…`, `site.…`.

## 10. New enum values

Please add these to your lists before the merge:

- `PERMISSIONS`: `ai.pause`
- `NOTIFICATION_TYPES`: `broadcast.waiting`, `broadcast.approved`, `broadcast.failed`, `post.published`, `post.failed`,
  `plan.approved`
- `ACTIVITY_ACTIONS`: `domain.claimed`, `domain.live`, `domain.released`, `domain.restored`, `autonomy.changed`, `plan.approved`,
  `ai.paused_by_owner`, `ai.resumed_by_owner`
- `action.refused`, metadata `refusal`: `ai_paused_by_owner`
- 409 reasons: `domain_taken`, `not_ready`, `ai_paused_by_owner`
- `POLICY_OUTCOMES`: `confirm` is now also the rule for broadcasts (Owner, Admin)

`confirmation_required` is not new, but two more actions answer it: `whatsapp.broadcast` and `email.broadcast`.

## 11. Approved texts (Raja, 30 Dec 2026)

From `@marketing-os/contracts`; please do not copy them.

| Text                                | Use                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------- |
| Import: question                    | `IMPORT_CONSENT_QUESTION`                                                             |
| Import: the two answers per channel | `IMPORT_CONSENT_OPTIONS` (`consented`, `unknown`)                                     |
| Import: the statement we keep       | `importConsentStatement(channel, businessName)`: show it when "Yes" is chosen         |
| Form boxes, never ticked beforehand | `formConsentText(channel, businessName)`                                              |
| Special ad categories               | `SPECIAL_AD_CATEGORY_OPTIONS`: already changed, also the order ("None of these" last) |

**To change in the web app:**

1. `components/contacts/import-adapter.ts`: build `IMPORT_CONSENT_BASES` from `IMPORT_CONSENT_OPTIONS`. It still shows three old answers.
2. `components/contacts/import-wizard.tsx`: the heading "How did these people agree to hear from you?" becomes
   `IMPORT_CONSENT_QUESTION`; show the statement under "Yes". The API already saves it as proof, so the person must see it.
3. `app/b/[businessId]/contacts/import/import-export-pages.test.tsx` looks for the old answers ("They agreed to get messages…", "I'm not sure").
4. `mocks/contact-imports.ts` builds the proof from the old label; the API saves the statement, then the note.
5. `components/leads/lead-form-builder.tsx`: the two boxes start empty. Fill them with `formConsentText`.
6. `mocks/campaign-publishing.ts` (`setBudget`): a cut goes through; a raise waits above 20 % or ₹2,000.
7. `app/design/import-media-day12-demo.tsx` and `app/design/onboarding-day10-demo.tsx` show sample answers and budget ranges of their own.

Done in PR #90. `CONSENT_BASIS_OPTIONS` is gone since Week 8; the API still accepts `not_consented`, for older imports.
