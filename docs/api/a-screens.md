# Developer A's screens: what Developer B adds and should know

Branch `a-screens-and-recovery`, 31 Dec 2026. Five screens in new folders, built with your design system, components and API client. No
shared file was changed, so **the screens work by address only until you add the lines in section 2**.

## 1. The screens

All under `/b/{businessId}` except the last one.

| Path                                           | What it does                                                                          | Who changes it       | Others                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------- |
| `/settings/ai`                                 | Pause and resume all AI; what keeps running; who paused and when; our own pause apart | Owner                | Read                                      |
| `/settings/autonomy`                           | Manual, Assist, Autopilot; limits; how long a request waits; what needs an approval   | Owner, Admin         | Read                                      |
| `/contacts/segments`, `/new`, `/{segmentId}`   | List, rule builder with live count, "needs attention", suggestion from a sentence     | Owner, Admin, Editor | Read                                      |
| `/settings/notifications`                      | A member's own email choices                                                          | Each member          | –                                         |
| `/settings/delete`                             | Delete the business: warning, typed name, recent sign-in                              | Owner                | A note that only an Owner can             |
| `/businesses/{businessId}/deletion` (no `/b/`) | "Deletion scheduled" with the date, and Cancel. The business itself is locked then    | Owner                | "You do not have access to this business" |

Files: `apps/web/src/app/b/[businessId]/settings/{ai,autonomy,notifications,delete}/`, `…/contacts/segments/`,
`apps/web/src/app/businesses/[businessId]/deletion/`, and `apps/web/src/lib/api/endpoints-{ai-control,segments,business-deletion,notification-preferences}.ts`.

## 2. Lines for you to add

### `apps/web/src/config/navigation.ts`

Add to the type of `path`:

```ts
| '/contacts/segments' | '/settings/ai' | '/settings/autonomy' | '/settings/notifications' | '/settings/delete'
```

Then the items. After "Contacts & Leads" (which stays highlighted on the segments page as well; your choice whether to change that):

```ts
{ label: 'Segments', icon: 'people', path: '/contacts/segments' },
```

After "Connected Accounts":

```ts
{ label: 'Pause AI', icon: 'sparkle', path: '/settings/ai' },
{ label: 'Autonomy & limits', icon: 'settings', path: '/settings/autonomy' },
{ label: 'My notifications', icon: 'mail', path: '/settings/notifications' },
{ label: 'Delete business', icon: 'settings', path: '/settings/delete' },
```

If five items are too many for the sidebar, links on your Settings page do as well.

### `apps/web/src/mocks/handlers.ts`

```ts
import { aScreenHandlers } from '@/app/b/[businessId]/_a-screens/mock';
// …
accounts: [...aScreenHandlers, ...accountHandlers],
```

Mine go first: a scheduled deletion locks every other route, and `/contacts/segments` must not be read as a contact.

### `apps/web/src/components/business/business-frame.tsx`

In `BusinessFrame`, before `if (business.state.status === 'error' || me.state.status === 'error')`:

```tsx
if (business.state.status === 'error' && isBusinessLocked(business.state.error)) {
  return (
    <AppShell topBarEnd={topBar}>
      <BusinessLocked businessId={businessId} />
    </AppShell>
  );
}
```

with `import { BusinessLocked, isBusinessLocked } from '@/app/businesses/[businessId]/deletion/business-locked';`. Without it an Owner who opens a
business that is being deleted reads "This page could not be loaded" and does not find Cancel.

## 3. Contract changes

- **New endpoint:** `POST …/contacts/segments/suggest`, `{ sentence }` (3 to 300 characters) → `{ suggestion: { name, rules, why } | null, leftOut, credits }`.
  Owner, Admin, Editor. `Idempotency-Key` accepted. 503 with `reason` `ai_paused`, `ai_unavailable` or `ai_answer_unusable`; 409
  `ai_paused_by_owner`; 429 (D47).
- **No enum in the contracts has a new value in this pull request.**
- **Coming, please add it first:** `CAMPAIGN_HOLD_KINDS` gets `start_stopped` (D48): an Owner or Admin paused or cancelled a campaign's planned start.
  Your mock `apps/web/src/mocks/campaign-publishing.ts` lists every kind in `HOLD_WHY` and `HOLD_LIFT`. Until you tell me it is in, the API
  sends such a hold as `pause_all`; `hold.reason` already says "An Owner or Admin stopped its planned start. …", and your page shows that text.
- **Behaviour in Scheduled Tasks:** after an Owner or Admin paused or cancelled a campaign's start, Resume and Run now by an Editor answer 409
  `campaign_on_hold`. An Owner or Admin can press them. The policy table has a new row, `meta.campaign.restart_stopped`.

## 4. Please review

Design consistency of the five screens: spacing, headings, button order, the words. Known limits:

- `materialChanges` (which edits to a planned post need a new approval) is not on the autonomy screen: there is no plans module yet.
