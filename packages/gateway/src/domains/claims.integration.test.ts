/**
 * One business per web address (D38), on the real PostgreSQL: two businesses at the same moment, release and claim again,
 * what the loser learns, and what the deletion of a business does to its addresses and to the modules' lock hooks.
 */
import { randomUUID } from 'node:crypto';
import { domainTakenDetailsSchema } from '@marketing-os/contracts';
import { AppError, getContext } from '@marketing-os/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createActionRegistry } from '../actions.js';
import { businessDeletionActions } from '../business-deletion/actions.js';
import type { BusinessLockHook } from '../business-deletion/lock-hooks.js';
import { createGateway } from '../gateway.js';
import {
  activityOf,
  asPerson,
  createTestBusiness,
  testDatabase,
  type TestBusiness,
} from '../test/support.js';
import { claimDomain, markDomainLive, releaseDomain } from './claims.js';

const database = testDatabase();
afterAll(() => database.close());

const as = <T>(b: TestBusiness, work: () => Promise<T>) =>
  asPerson(database, b.businessId, b.owner, work, { recentLogin: true });
const site = randomUUID();
const claim = (b: TestBusiness, domain: string, siteId: string | null = site) =>
  as(b, () => claimDomain(getContext(), domain, siteId));
const live = (b: TestBusiness, domain: string) => as(b, () => markDomainLive(getContext(), domain));
const release = (b: TestBusiness, domain: string) =>
  as(b, () => releaseDomain(getContext(), domain));
const claims = (b: TestBusiness) =>
  database.forBusiness(b.businessId).domainClaim.findMany({ orderBy: { id: 'asc' } });
const logged = async (b: TestBusiness) =>
  (await activityOf(database, b.businessId)).filter((entry) => entry.action.startsWith('domain.'));
const errorOf = async (work: Promise<unknown>): Promise<AppError> => {
  const error: unknown = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof AppError)) throw new Error('expected an AppError');
  return error;
};
const name = () => `d-${randomUUID().slice(0, 13)}.example.com`;

let one: TestBusiness;
let two: TestBusiness;
beforeEach(async () => {
  one = await createTestBusiness(database, 'dom-one');
  two = await createTestBusiness(database, 'dom-two');
});

describe('one business per address', () => {
  it('two businesses at the same moment: one gets it, the other learns only that it is taken', async () => {
    for (let round = 0; round < 5; round += 1) {
      const domain = name();
      const results = await Promise.allSettled([claim(one, domain), claim(two, domain)]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const lost = results.find((r) => r.status === 'rejected');
      const error = lost?.reason as AppError;
      expect([error.code, error.status]).toEqual(['CONFLICT', 409]);
      expect(domainTakenDetailsSchema.parse(error.details)).toEqual({ reason: 'domain_taken' });
      for (const { businessId } of [one, two]) {
        expect(JSON.stringify([error.message, error.details])).not.toContain(businessId);
      }
      const all = [...(await claims(one)), ...(await claims(two))];
      expect(all.filter((row) => row.domain === domain)).toHaveLength(1);
    }
  });

  it('the same business at the same moment, or again: one claim, one entry; the site can change', async () => {
    const domain = name();
    await Promise.all([claim(one, domain), claim(one, domain), claim(one, domain)]);
    expect(await claims(one)).toHaveLength(1);
    expect((await logged(one)).map((entry) => entry.action)).toEqual(['domain.claimed']);
    await live(one, domain);
    await live(one, domain);
    const other = randomUUID();
    expect(await claim(one, domain, other)).toEqual({ domain, siteId: other, status: 'live' });
    expect((await logged(one)).map((entry) => entry.metadata)).toEqual([
      { domain, siteId: site },
      { domain, siteId: site },
      { domain, siteId: other, previousSiteId: site },
    ]);
  });

  it('however it is typed, it is the same address', async () => {
    const id = randomUUID().slice(0, 8);
    expect((await claim(one, ` Bücher-${id}.Example.COM. `)).domain).toMatch(/^xn--bcher-/);
    expect((await errorOf(claim(two, `bücher-${id}.example.com`))).details).toEqual({
      reason: 'domain_taken',
    });
    expect((await errorOf(claim(one, 'https://example.com/x'))).code).toBe('VALIDATION_ERROR');
  });

  it('released: the other business can have it; releasing again does nothing', async () => {
    const domain = name();
    await claim(one, domain);
    expect(await release(two, domain)).toBe(false);
    expect((await errorOf(live(two, domain))).code).toBe('NOT_FOUND');
    expect(await release(one, domain)).toBe(true);
    expect(await release(one, domain)).toBe(false);
    expect(await claim(two, domain)).toMatchObject({ status: 'claimed' });
    expect((await errorOf(claim(one, domain))).status).toBe(409);
    expect((await claims(one)).map((row) => row.status)).toEqual(['released']);
  });

  it('is undone with the transaction it is part of', async () => {
    const domain = name();
    const failing = as(one, () =>
      getContext().db.$transaction(async (tx) => {
        await claimDomain(getContext(), domain, site, tx);
        throw new Error('later step failed');
      }),
    );
    await expect(failing).rejects.toThrow('later step failed');
    expect(await claims(one)).toEqual([]);
    expect(await claim(two, domain)).toMatchObject({ domain });
  });
});

describe('a business that is deleted, or kept', () => {
  let calls: unknown[] = [];
  let fails = false;
  const hook: BusinessLockHook = {
    module: 'website',
    locked: (_tx, change) => {
      if (fails) return Promise.reject(new Error('hook failed'));
      calls.push(['locked', getContext().businessId, change]);
      return Promise.resolve();
    },
    unlocked: (_tx, change) => {
      calls.push(['unlocked', getContext().businessId, change]);
      return Promise.resolve();
    },
  };
  const actions = (hooks: BusinessLockHook[]) =>
    businessDeletionActions({
      graceDays: () => Promise.resolve(7),
      now: () => new Date(),
      lockHooks: hooks,
    });
  const gateway = createGateway({
    platform: database.platform,
    actions: createActionRegistry(actions([hook])),
  });
  const act = (b: TestBusiness, type: string) => as(b, () => gateway.execute({ type, input: {} }));
  beforeEach(() => {
    calls = [];
    fails = false;
  });

  it('lets go of every address at once and tells each module; an Owner who keeps it gets them back', async () => {
    const [shown, planned, wanted, old] = [`a-${name()}`, `b-${name()}`, `c-${name()}`, name()];
    await claim(one, shown);
    await live(one, shown);
    await claim(one, planned, null);
    await claim(one, wanted);
    await claim(one, old);
    await release(one, old);

    await act(one, 'business.delete');
    const had = [
      { domain: shown, siteId: site, live: true },
      { domain: planned, siteId: null, live: false },
      { domain: wanted, siteId: site, live: false },
    ];
    expect(calls).toEqual([['locked', one.businessId, { domains: had }]]);
    expect((await claims(one)).every((row) => row.status === 'released')).toBe(true);

    await claim(two, wanted);
    await act(one, 'business.cancel_deletion');
    // `old` was given up before: it does not come back.
    expect(calls[1]).toEqual([
      'unlocked',
      one.businessId,
      { domains: had.slice(0, 2), lost: [wanted] },
    ]);
    expect(await claim(one, shown)).toMatchObject({ status: 'live' });
    expect((await errorOf(claim(one, wanted))).status).toBe(409);
    expect((await logged(one)).slice(-2).map((e) => [e.action, e.metadata])).toEqual([
      ['domain.restored', { domain: shown, siteId: site, live: true }],
      ['domain.restored', { domain: planned, siteId: null, live: false }],
    ]);
  });

  it('a hook that fails undoes the whole request', async () => {
    const domain = name();
    await claim(one, domain);
    fails = true;
    await expect(act(one, 'business.delete')).rejects.toThrow('hook failed');
    expect((await claims(one)).map((row) => row.status)).toEqual(['claimed']);
    const business = await database.forBusiness(one.businessId).business.findFirstOrThrow();
    expect(business.deletionDueAt).toBeNull();
  });

  it('two hooks of the same module are refused at the start', () => {
    expect(() => actions([hook, hook])).toThrow('same module');
  });
});
