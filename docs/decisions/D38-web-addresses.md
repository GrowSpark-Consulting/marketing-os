# D38: One business per web address

**Date:** 29 Dec 2026 (Week 6). **Plan:** V1 3.2, 9.4. **Code:** `packages/gateway/src/domains/`,
`packages/db/src/site-hosts.ts`, `packages/db/prisma/schema/a-domains.prisma`.

## Decision

1. `domain_claims` says which business has a domain or subdomain: `claimed` (reserved), `live` (visitors see the website) or
   `released`. Only one business at a time can hold an address. The database enforces it with a partial unique index over
   all businesses, so two requests at the same moment cannot both win.
2. **It is on the list of global tables, and still has a `business_id`.** The rule it keeps ("one holder in the whole
   system") cannot be a rule inside one business, so an index that does not start with `business_id` is needed. Its rows
   do belong to a business: the tenant client reaches only the current business's rows, and they are exported and erased
   with it. Without the `business_id` every claim would need a read across businesses.
3. Claiming needs no such read: the insert either works or does nothing. The answer to the loser is 409 `domain_taken`,
   never who has it.
4. One read across businesses, approved for this: `resolveBusinessByHost` (`@marketing-os/db/site-hosts`, API and worker
   only). It gives the business and site ID of a **live** address whose business is not being deleted, else nothing.
5. An address is stored in one form: lower case, no dot at the end, punycode. Claim and lookup use the same function.
6. A business that is locked for deletion lets go of its addresses at once, in the same transaction, and each module's
   `BusinessLockHook` is called. When an Owner keeps the business, it gets back the addresses nobody took meanwhile, as they
   were (live ones are live again), and the hooks are told which ones, and which are lost.

## Consequences

- An address is not proof of ownership. The website module claims it after its DNS check, or somebody could block an address
  that is not theirs.
- During the 7 days before a deletion another business can take the address. That is wanted: a customer who starts again with
  a new business must not wait. It also means an Owner who changes their mind may have lost it.
- On import (D25) all addresses start as `claimed`: DNS still points at the old instance.
