# Week 6: what Developer B can call

Branch `week-6-approvals-website-infra`. Contracts: `packages/contracts/src/shared/`. Sections marked _coming_ are filled in
on this branch before the pull request is ready.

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
