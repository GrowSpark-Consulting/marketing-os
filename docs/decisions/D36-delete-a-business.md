# D36: Deleting a whole business

Status: accepted, 29 Dec 2026 (day 33, Developer A). Sources: V1 plan 9.1, 9.4, 9.6; D11, D13, D19, D20, D25.
Contract: `packages/contracts/src/shared/business-deletion.ts`. For module authors: `docs/api/business-deletion.md`.

## Two steps

1. **Asking** (`POST …/deletion`): Owner with a recent sign-in, through the gateway (`business.delete`), logged. In one
   transaction the business is locked, every campaign goes to the pause job, the erase is scheduled and the Owners' email
   is queued. Then `business.deletion_stop` disconnects Facebook and destroys every stored token.
2. **Erasing** (`business.erase`), after the grace period: the files in every bucket, every row, the business itself, then
   the last email to the Owners.

The grace period is the platform setting `business.deletion_grace_days` (7; 1 to 90 days). Until the erase starts, an Owner
can cancel (`POST …/deletion/cancel`, same rules). Then the business works again, but its ads stay paused and Facebook
must be connected again: those cannot be undone by us.

## Locked

- Every route of the business answers 403 `FORBIDDEN` with `details.reason: 'business_deletion_scheduled'` and `dueAt`, for
  every member. Only the three deletion routes answer (`whileLocked: true` in the route registry). Somebody who is not
  a member still gets 404.
- `GET /me` lists the business for its Owners only, with `deletion.dueAt`. An invitation to it answers 404.
- Jobs of the business wait (asked again every hour) and run after a cancel. Only job types marked `whileLocked` run:
  the deletion itself, pausing ads, Meta's data-deletion request and the erase of one contact.
- The gateway checks the recent sign-in of every `business.owner` action itself too, so a route that forgets it cannot
  pass one.

## Order, and what happens when Facebook does not answer

- The token is what pauses the ads, so Facebook is disconnected only once all campaigns are paused. The job asks again for a
  day at most. After that the connection and its tokens go anyway, and the Owners get an email that names the campaigns
  that may still run.
- The ads and forms on Facebook stay: they belong to the customer's Facebook account.
- An error outside never keeps the data here: the erase tries, then deletes.
- An hourly pass (`maintenance.ts`) queues again what stood still for an hour.

## One list of tables

- `packages/db/src/business-data/`: `a-tables.ts` and `b-tables.ts`, children first. The deletion and the later
  export (D25) both go by it. `business-data.test.ts` fails when a table of the schema is missing, when the order is
  wrong, or when the table in D25 says something else.
- Files need no list: everything of a business is under `businesses/{businessId}/` (in files-temp
  `{area}/businesses/{businessId}/`), in every bucket.
- What is outside (ads, later websites and numbers) is taken down by the module's `BusinessEraser`.

## What stays

- One row in `business_deletions`: business ID, when it was asked, when it was done, the ID of the user who asked. No name.
- The activity log of the business goes too. It is append-only (rule 18): its trigger lets a delete through only for a
  business whose erase has started.
- The users' own accounts: they may belong to other businesses.
- Backups, until they expire.

## Where it may be done

`@marketing-os/db/maintenance` (apps/worker only) holds `createBusinessErasureStore`. `listOverdue` reads across
businesses, IDs only. This extends the approved maintenance exception (CLAUDE.md rule 8); no new subpath.
