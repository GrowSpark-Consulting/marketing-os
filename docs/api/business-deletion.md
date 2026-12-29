# When a business is deleted: what your module must do

For Developer B and every new module. Why it works this way: `docs/decisions/D36-delete-a-business.md`.

## 1. Each new table: one line (always)

In the pull request that adds a business-owned table, add it to `packages/db/src/business-data/b-tables.ts`:

```ts
b('site_pages'),                                                     // deleted and exported
b('site_visits', { export: { skip: 'counted again from raw data' } }), // deleted, not exported
b('site_files', { files: ['media'] }),                               // has files in this storage area
```

- **Children before parents**: a table comes before the tables it points at.
- Two tables that point at each other: name the column that is cleared first in `laterColumns`.
- Add the same row to the table in `docs/decisions/D25-business-export.md`.
- CI (`business-data.test.ts`) fails while something is missing or in the wrong order, and says which table.

That is all for rows. Files need nothing, as long as they go through `packages/storage`.

## 2. Things outside our database: an eraser (only if you have some)

A published website, a domain, a phone number, a connected mailbox: anything that keeps working, costs money or gives us
access when our rows are gone. Write a `BusinessEraser` (type from `@marketing-os/gateway`):

```ts
export const websiteBusinessEraser = (deps): BusinessEraser => ({
  module: 'website',
  async stop({ force }) {
    // In the business's context: getContext().db
    // Take the site offline and give up the domain.
    return 'done'; // or 'wait': not finished, ask again in a few minutes
  },
});
```

Then add it to `erasers` in `apps/worker/src/jobs.ts` (one line, Developer A reviews).

- It is called right after the Owner asked, and again just before the data goes. **It must be safe to repeat** and
  answer `done` when there is nothing to do.
- It is not told when an Owner cancels. Don't destroy what the customer would need again: take the site offline, keep its
  rows. After a cancel, the customer publishes again.
- `wait` is asked again for a day. `force: true` is the last time: do what you can.
- If you throw, it is tried again; it never keeps the data here for ever.
- Tokens in the vault are destroyed for you afterwards. If you need one to stop something, use it in `stop`.
- Test: something to stop, nothing to stop, called twice.

## 3. While a business is locked

- Its API routes answer 403 with `reason: 'business_deletion_scheduled'` before your handler runs. Don't set `whileLocked` on
  a route.
- Its jobs wait and run after a cancel. So a job may run up to months late: check that its work is still wanted. Set
  `whileLocked` on a job type only if it must run during a deletion, for example because it takes something offline.
- **Public addresses** (a website, a form, a webhook) don't go through the business routes. They must look at
  `deletionDueAt` of the business themselves, and answer as if it did not exist (404) when it is set.

## 4. Screens

- `GET /me` → a business with `deletion` is locked. Only Owners see it. Show the date and "Keep this business".
- `GET …/deletion` gives `graceDays`: show it before asking for confirmation.
- `POST …/deletion` (Idempotency-Key, no body) and `POST …/deletion/cancel` (no body): 403 `reauth_required` → sign in
  again, as for connected accounts.
- After a cancel, say that ads are still paused and Facebook must be connected again.
- 409 reasons: `deletion_already_scheduled`, `deletion_not_scheduled`, `deletion_started`.
- Any 403 with `reason: 'business_deletion_scheduled'`: go to the list of businesses.
