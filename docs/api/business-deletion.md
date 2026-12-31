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
- **A table about a contact** (it has a `contact_id`): a foreign key to `contacts`, and `person` in its line: the section of
  "export my data" its rows are in (`apps/api/src/services/contact-files.ts`), or `{ skip: 'why the person does not get
them' }`. Its rows must also go with the contact's erase: `onDelete: Cascade`, or one line in
  `packages/db/src/maintenance.ts` (Developer A). Three tests fail while one of these is missing.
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
- It is not told when an Owner cancels: that is what a lock hook is for (below). Don't destroy what the customer would need
  again: take the site offline, keep its rows.
- `wait` is asked again for a day. `force: true` is the last time: do what you can.
- If you throw, it is tried again; it never keeps the data here for ever.
- Tokens in the vault are destroyed for you afterwards. If you need one to stop something, use it in `stop`.
- Test: something to stop, nothing to stop, called twice.

## 3. Something that must change at once, and back again: a lock hook

For example the website renderer's list of host names: it has no database, so somebody has to take the host out the moment the
business is locked, and put it back when an Owner cancels. Type from `@marketing-os/gateway`:

```ts
export const websiteLockHook: BusinessLockHook = {
  module: 'website',
  // domains: { domain, siteId, live }[], already released
  locked: (tx, { domains }) => queueHostMapChange(tx, { remove: domains }),
  // domains: what the business has again, as before; lost: names that another business took meanwhile
  unlocked: (tx, { domains, lost }) =>
    queueHostMapChange(tx, { add: domains.filter((d) => d.live) }),
};
```

Then add it to `lockHooks` in `apps/api/src/server.ts` (one line, Developer A reviews).

- Both run **inside the transaction** that locks or unlocks the business. Only write rows and queue jobs there
  (`enqueueInTransaction(tx, …)`); never call another service. If you throw, the whole request is undone.
- The job queued in `locked` needs `whileLocked: true` on its job type, or it waits until a cancel.
- Your domains need no code: they are released with the lock and given back on a cancel (D38). For the domains in `lost`, tell
  the customer.
- Hook and eraser are both called. The hook is quick and has a way back; the eraser takes things down and is tried again.

## 4. While a business is locked

- Its API routes answer 403 with `reason: 'business_deletion_scheduled'` before your handler runs. Don't set `whileLocked` on
  a route.
- Its jobs wait and run after a cancel. So a job may run up to months late: check that its work is still wanted. Set
  `whileLocked` on a job type only if it must run during a deletion, for example because it takes something offline.
- **Public addresses** (a website, a form, a webhook) don't go through the business routes. They must look at
  `deletionDueAt` of the business themselves, and answer as if it did not exist (404) when it is set. For a host
  name, `resolveBusinessByHost` (`@marketing-os/db/site-hosts`) does it for you.

## 5. Screens

- `GET /me` → a business with `deletion` is locked. Only Owners see it. Show the date and "Keep this business".
- `GET …/deletion` gives `graceDays`: show it before asking for confirmation.
- `POST …/deletion` (Idempotency-Key, no body) and `POST …/deletion/cancel` (no body): 403 `reauth_required` → sign in
  again, as for connected accounts.
- After a cancel, say that ads are still paused and Facebook must be connected again.
- 409 reasons: `deletion_already_scheduled`, `deletion_not_scheduled`, `deletion_started`.
- Any 403 with `reason: 'business_deletion_scheduled'`: go to the list of businesses.
