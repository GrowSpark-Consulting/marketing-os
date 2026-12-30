/**
 * One business per web address (V1 plan 3.2; D38): the shared helpers of the website module's domain routes and jobs.
 *
 * Everything goes through the tenant client: this code never sees another business's claim. The database decides who gets
 * an address (a partial unique index over all businesses), so two businesses that ask at the same moment cannot both
 * win; the loser learns only that it is taken.
 *
 * - `claimDomain`: the address belongs to this business. Again for the same business: fine; `siteId` is updated.
 * - `markDomainLive`: visitors see the website on it; only then does `resolveBusinessByHost` answer.
 * - `releaseDomain`: given up; the next business that asks gets it.
 *
 * Give `tx` to do it in the same transaction as your own rows.
 */
import { DOMAIN_TAKEN_REASON, type DomainClaimStatus } from '@marketing-os/contracts';
import {
  ConflictError,
  NotFoundError,
  recordActivity,
  ValidationError,
  type ActivityMetadata,
  type ExecutionContext,
} from '@marketing-os/core';
import { normaliseDomain, type TenantTransaction } from '@marketing-os/db';

export interface ClaimedDomain {
  /** In its stored form. */
  domain: string;
  siteId: string | null;
  status: Exclude<DomainClaimStatus, 'released'>;
}

/** A claim that is not released. */
const HELD = { not: 'released' } as const;

function storedForm(domain: string): string {
  const stored = normaliseDomain(domain);
  if (stored === null) {
    const message = 'Enter a web address such as www.example.com.';
    throw new ValidationError(message, {
      details: { issues: [{ path: ['domain'], code: 'invalid_domain', message }] },
    });
  }
  return stored;
}

const inTransaction = <T>(
  ctx: ExecutionContext,
  tx: TenantTransaction | undefined,
  work: (tx: TenantTransaction) => Promise<T>,
) => (tx === undefined ? ctx.db.$transaction(work) : work(tx));

const log = (
  tx: TenantTransaction,
  action: 'domain.claimed' | 'domain.live' | 'domain.released' | 'domain.restored',
  claim: { id: string; domain: string; siteId: string | null },
  more: ActivityMetadata = {},
) =>
  recordActivity(
    action,
    { type: 'domain_claim', id: claim.id },
    null,
    { domain: claim.domain, siteId: claim.siteId, ...more },
    tx,
  );

const held = (tx: TenantTransaction, domain: string) =>
  tx.domainClaim.findFirst({ where: { domain, status: HELD } });

/** A new claim, or null when somebody has the address: also when they got it a moment ago. */
async function insertClaim(
  tx: TenantTransaction,
  data: {
    businessId: string;
    domain: string;
    siteId: string | null;
    claimedAt: Date;
    liveAt?: Date;
  },
) {
  // ON CONFLICT DO NOTHING: a plain insert that fails would end the caller's transaction.
  const status = data.liveAt === undefined ? 'claimed' : 'live';
  const { count } = await tx.domainClaim.createMany({
    data: { ...data, status },
    skipDuplicates: true,
  });
  return count === 0 ? null : held(tx, data.domain);
}

/** 409 `domain_taken` when another business has it, without a word about which one. */
export async function claimDomain(
  ctx: ExecutionContext,
  domain: string,
  siteId: string | null,
  tx?: TenantTransaction,
): Promise<ClaimedDomain> {
  const stored = storedForm(domain);
  return inTransaction(ctx, tx, async (db) => {
    let claim = await held(db, stored);
    if (claim === null) {
      const businessId = ctx.requireBusinessId();
      claim = await insertClaim(db, { businessId, domain: stored, siteId, claimedAt: new Date() });
      if (claim !== null) await log(db, 'domain.claimed', claim);
      // Not ours a moment ago, and taken now: by ourselves in another request, or by somebody else.
      claim ??= await held(db, stored);
      if (claim === null) {
        throw new ConflictError('This web address is already used on Marketing OS.', {
          details: { reason: DOMAIN_TAKEN_REASON },
        });
      }
    }
    if (claim.siteId !== siteId) {
      await db.domainClaim.updateMany({ where: { id: claim.id, status: HELD }, data: { siteId } });
      await log(db, 'domain.claimed', { ...claim, siteId }, { previousSiteId: claim.siteId });
    }
    return { domain: stored, siteId, status: claim.status === 'live' ? 'live' : 'claimed' };
  });
}

/** For the go-live job, once DNS and the certificate work. 404 when this business does not have the address. */
export async function markDomainLive(
  ctx: ExecutionContext,
  domain: string,
  tx?: TenantTransaction,
): Promise<ClaimedDomain> {
  const stored = storedForm(domain);
  return inTransaction(ctx, tx, async (db) => {
    const changed = await db.domainClaim.updateMany({
      where: { domain: stored, status: 'claimed' },
      data: { status: 'live', liveAt: new Date() },
    });
    const claim = await held(db, stored);
    if (claim === null) throw new NotFoundError();
    if (changed.count > 0) await log(db, 'domain.live', claim);
    return { domain: stored, siteId: claim.siteId, status: 'live' };
  });
}

/** True: it was ours and is free now. False: there was nothing to release (safe to repeat). */
export async function releaseDomain(
  ctx: ExecutionContext,
  domain: string,
  tx?: TenantTransaction,
): Promise<boolean> {
  const stored = storedForm(domain);
  return inTransaction(ctx, tx, async (db) => {
    const claim = await held(db, stored);
    if (claim === null) return false;
    const { count } = await db.domainClaim.updateMany({
      where: { id: claim.id, status: HELD },
      data: { status: 'released', releasedAt: new Date() },
    });
    if (count > 0) await log(db, 'domain.released', claim, { cause: 'released' });
    return count > 0;
  });
}

/** An address the deletion of a business took away, or gave back. */
export interface LockedDomain {
  domain: string;
  siteId: string | null;
  /** Visitors saw the website on it. */
  live: boolean;
}

/** The lock step of a deletion (D36): every address of the business is free from now on. */
export async function releaseAllDomains(
  tx: TenantTransaction,
  requestedAt: Date,
): Promise<LockedDomain[]> {
  const claims = await tx.domainClaim.findMany({
    where: { status: HELD },
    orderBy: { domain: 'asc' },
  });
  await tx.domainClaim.updateMany({
    where: { id: { in: claims.map(({ id }) => id) } },
    data: { status: 'released', releasedAt: requestedAt },
  });
  for (const claim of claims)
    await log(tx, 'domain.released', claim, { cause: 'business_deletion' });
  return claims.map(({ domain, siteId, status }) => ({ domain, siteId, live: status === 'live' }));
}

/**
 * An Owner keeps the business: it gets back what the deletion asked for at `requestedAt` took away, as it was. An address
 * that somebody else has by now is in `lost`.
 */
export async function restoreDomains(
  tx: TenantTransaction,
  businessId: string,
  requestedAt: Date,
  now: Date,
): Promise<{ restored: LockedDomain[]; lost: string[] }> {
  const released = await tx.domainClaim.findMany({
    where: { status: 'released', releasedAt: requestedAt },
    orderBy: { domain: 'asc' },
  });
  const restored: LockedDomain[] = [];
  const lost: string[] = [];
  for (const { domain, siteId, liveAt } of released) {
    const claim = await insertClaim(tx, {
      businessId,
      domain,
      siteId,
      claimedAt: now,
      ...(liveAt === null ? {} : { liveAt }),
    });
    if (claim === null) {
      lost.push(domain);
      continue;
    }
    const live = claim.status === 'live';
    await log(tx, 'domain.restored', claim, { live });
    restored.push({ domain, siteId, live });
  }
  return { restored, lost };
}
