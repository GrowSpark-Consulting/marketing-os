/**
 * Which business has a web address (Week 6; V1 plan 3.2; D38). A domain or subdomain belongs to one business at a time.
 * There are no routes of its own: the website module's domain routes claim and release through
 * `claimDomain` / `releaseDomain` of `@marketing-os/gateway` and pass this 409 on as it is.
 *
 * - `claimed`: this business has the address; visitors do not see its website there yet.
 * - `live`: visitors see the website; only a live address answers in `resolveBusinessByHost`.
 * - `released`: given up. The next business that asks gets it.
 *
 * Addresses are kept in one form: lower case, no dot at the end, `xn--…` for letters outside a–z.
 */
import { z } from 'zod';

export const DOMAIN_CLAIM_STATUSES = ['claimed', 'live', 'released'] as const;
export const domainClaimStatusSchema = z.enum(DOMAIN_CLAIM_STATUSES);
export type DomainClaimStatus = z.infer<typeof domainClaimStatusSchema>;

export const DOMAIN_TAKEN_REASON = 'domain_taken';
/**
 * `details` of the 409 CONFLICT: somebody else on Marketing OS has this address. It never says who, not even whether it
 * is a business of the same person.
 */
export const domainTakenDetailsSchema = z.strictObject({ reason: z.literal(DOMAIN_TAKEN_REASON) });
