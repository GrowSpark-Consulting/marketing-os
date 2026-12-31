# What may look across businesses

Everything else goes through the tenant client, which sees one business. This is the complete list of code in `packages/db`
that holds the raw database client. `packages/db/src/cross-business.integration.test.ts` compares it with the code: a new
store, a new function in one, or a new subpath fails CI until it is described here **and approved** (CLAUDE.md rules 3,
8 and 26: stop and ask).

Reach: `one` = only the business whose ID is given. `none` = no business data. `across` = reads or writes rows of more
than one business; the last column says exactly which.

## Narrow subpaths

| Subpath                 | Function                       | Reach  | What it touches                                                                     |
| ----------------------- | ------------------------------ | ------ | ----------------------------------------------------------------------------------- |
| `outbox-relay`          | `listPending`                  | across | unsent outbox rows: business ID, job name and payload (IDs only)                    |
| `outbox-relay`          | `markSent`                     | across | `sent_at` of one row by its ID                                                      |
| `outbox-relay`          | `recordFailure`                | across | attempts and a short error code of one row by its ID                                |
| `maintenance`           | `eraseContact`                 | one    | one contact whose erase was requested, with everything about it                     |
| `maintenance`           | `deleteExpiredIdempotencyKeys` | across | deletes expired rows; reads nothing                                                 |
| `maintenance` (erasure) | `claim`                        | one    | marks a business whose grace period is over                                         |
| `maintenance` (erasure) | `eraseRows`                    | one    | deletes the rows of a claimed business                                              |
| `maintenance` (erasure) | `finish`                       | one    | deletes a claimed business and writes `business_deletions`                          |
| `maintenance` (erasure) | `listOverdue`                  | across | the IDs of businesses whose deletion stands still                                   |
| `vault-store`           | `find`                         | one    | a secret's metadata                                                                 |
| `vault-store`           | `findByRef`                    | one    | a secret's metadata                                                                 |
| `vault-store`           | `list`                         | one    | secrets' metadata                                                                   |
| `vault-store`           | `readSealed`                   | one    | a secret's encrypted columns                                                        |
| `vault-store`           | `create`                       | one    | a new secret                                                                        |
| `vault-store`           | `replaceValue`                 | one    | new key material of a secret                                                        |
| `vault-store`           | `setStatus`                    | one    | a secret's status                                                                   |
| `vault-store`           | `revoke`                       | one    | erases a secret's key material                                                      |
| `vault-store`           | `listForRewrap`                | across | wrapped data keys, for the master key rotation                                      |
| `vault-store`           | `replaceWrappedKey`            | one    | the wrapped data key of a secret                                                    |
| `vault-store`           | `countByKeyVersion`            | across | how many secrets use each master key                                                |
| `meta-callbacks`        | `recordRequest`                | across | `(business_id, id)` of the Meta connections of one Facebook user; writes their jobs |
| `meta-callbacks`        | `findByCode`                   | none   | a data deletion request by its public code                                          |
| `meta-callbacks`        | `markBusinessDone`             | none   | the counter of a data deletion request                                              |
| `meta-webhooks`         | `resolveLeadPage`              | across | the business ID that receives one Page's leads                                      |
| `meta-webhooks`         | `claimLeadPage`                | across | whether another business has the Page; writes only the caller's Page                |
| `meta-forwarder`        | `useNonce`                     | none   | used nonces                                                                         |
| `meta-forwarder`        | `spokeOfPage`                  | none   | which deployment has a Page                                                         |
| `meta-forwarder`        | `claimPage`                    | across | whether a business here has the Page (yes or no)                                    |
| `meta-forwarder`        | `releasePages`                 | none   | Pages of a deployment                                                               |
| `meta-forwarder`        | `releaseOtherSpokes`           | none   | Pages of deployments no longer on the list                                          |
| `meta-forwarder`        | `syncPages`                    | across | as `claimPage`                                                                      |
| `meta-forwarder`        | `addLeads`                     | none   | forwarded leads (IDs only)                                                          |
| `meta-forwarder`        | `claimDue`                     | none   | deliveries                                                                          |
| `meta-forwarder`        | `markDone`                     | none   | deliveries                                                                          |
| `meta-forwarder`        | `tryAgain`                     | none   | deliveries                                                                          |
| `meta-forwarder`        | `giveUp`                       | none   | deliveries                                                                          |
| `meta-forwarder`        | `deleteOld`                    | none   | deliveries                                                                          |
| `meta-forwarder`        | `listFailed`                   | none   | deliveries                                                                          |
| `meta-forwarder`        | `retryFailed`                  | none   | deliveries                                                                          |
| `meta-forwarder`        | `subscribedPages`              | across | the Meta IDs of Pages with leads on                                                 |
| `site-hosts`            | `resolveBusinessByHost`        | across | the business and site ID of the live claim of one host name (D38)                   |
| `task-recovery`         | `listScheduledRuns`            | across | task ID, business ID, job name and job ID of tasks that wait for a run (D49)        |
| `testing`               | `createTemporaryDatabase`      | none   | a throwaway local database, for tests                                               |

## In the main export (`createDatabase`)

| Store             | Function                   | Reach  | What it touches                        |
| ----------------- | -------------------------- | ------ | -------------------------------------- |
| `identity`        | `syncUser`                 | none   | the signed-in user                     |
| `identity`        | `getUser`                  | none   | one user                               |
| `identity`        | `listBusinessesForUser`    | across | the businesses the user is a member of |
| `identity`        | `createBusinessWithOwner`  | one    | the new business                       |
| `identity`        | `findInvitationBusinessId` | across | the business ID of one invitation      |
| `platform`        | `listAiTasks`              | none   | AI tasks and models                    |
| `platform`        | `listActionPolicies`       | none   | what needs an approval                 |
| `platform`        | `getSetting`               | none   | a platform setting                     |
| `platform`        | `setSetting`               | none   | a platform setting                     |
| `platform`        | `deleteSetting`            | none   | a platform setting                     |
| `aiUsage`         | `creditsByDay`             | one    | credits per day                        |
| `consentAudit`    | `people`                   | one    | counts of contacts by consent          |
| `consentAudit`    | `records`                  | one    | counts of consent records              |
| `metricsRollup`   | `refresh`                  | one    | works out daily counts and sums        |
| `brainMemory`     | `listHashes`               | one    | hashes of memory chunks                |
| `brainMemory`     | `replaceSources`           | one    | memory chunks                          |
| `brainMemory`     | `search`                   | one    | memory chunks                          |
| `userIdempotency` | `forUser`                  | none   | stored answers of one user             |

## Adding one

1. Can the tenant client do it, or a job per business? Then no exception is needed.
2. Ask. After approval: a narrow store with a subpath of its own, the list in `eslint/database-guard.js`, `guards.test.ts`,
   CLAUDE.md rule 8 (with the decision), a line here, and a case in the test that shows what another business's rows do.
3. Return IDs, a yes or no, or counts. Everything else is read in the business's own context.
