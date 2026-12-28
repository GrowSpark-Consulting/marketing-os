/** findCampaignSource against the real PostgreSQL: only this business's own campaigns and ads are found. */
import { randomUUID } from 'node:crypto';
import { getContext, runWithContext, type ExecutionContext } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findCampaignSource } from './campaign-tags.js';

const connectionString = process.env.DATABASE_URL ?? '';
if (connectionString === '') {
  throw new Error('DATABASE_URL is not set. Start Docker (pnpm infra:up) and create .env.');
}
const database = createDatabase({ connectionString });
afterAll(() => database.close());

const inBusiness = <T>(businessId: string, fn: (ctx: ExecutionContext) => Promise<T>) =>
  runWithContext(
    { requestId: `tags-${randomUUID()}`, actorType: 'system', database, businessId },
    () => fn(getContext()),
  );

async function newBusiness(label: string): Promise<string> {
  const run = randomUUID().slice(0, 8);
  const user = await database.identity.syncUser({
    provider: 'test',
    providerUserId: `tags-${label}-${run}`,
    email: `tags-${label}.${run}@example.com`,
    name: `Owner ${label}`,
  });
  const business = await database.identity.createBusinessWithOwner(user.id, {
    name: `Tags ${label} ${run}`,
    slug: `tags-${label}-${run}`,
  });
  return business.id;
}

/** A campaign with its one ad, as submitting a draft makes them. */
function newCampaign(business: string): Promise<{ campaignId: string; adId: string }> {
  return inBusiness(business, async (ctx) => {
    const businessId = ctx.requireBusinessId();
    const account = {
      adAccountExternalId: '1001',
      adAccountName: 'Sunrise Ads',
    };
    const draft = await ctx.db.campaignDraft.create({
      data: {
        businessId,
        ...account,
        adAccountCurrency: 'INR',
        adAccountTimezone: 'Asia/Kolkata',
        schemaVersion: 1,
        status: 'submitted',
        createdByType: 'system',
      },
      select: { id: true },
    });
    const campaign = await ctx.db.campaign.create({
      data: {
        businessId,
        ...account,
        draftId: draft.id,
        status: 'active',
        name: 'Check-ups',
        goal: 'leads',
        leadMethod: 'landing_page',
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        budgetMinor: 50_000n,
        budgetType: 'daily',
        budgetLevel: 'ad_set',
        requestedByType: 'system',
      },
      select: { id: true },
    });
    const part = { businessId, campaignId: campaign.id, name: 'Check-ups' };
    const adSet = await ctx.db.adSet.create({ data: part, select: { id: true } });
    const creative = await ctx.db.adCreative.create({ data: part, select: { id: true } });
    const ad = await ctx.db.ad.create({
      data: { businessId, adSetId: adSet.id, creativeId: creative.id, name: 'Check-ups' },
      select: { id: true },
    });
    return { campaignId: campaign.id, adId: ad.id };
  });
}

let mine: string;
let other: string;
let first: { campaignId: string; adId: string };
let second: { campaignId: string; adId: string };
let theirs: { campaignId: string; adId: string };
beforeAll(async () => {
  [mine, other] = await Promise.all([newBusiness('mine'), newBusiness('other')]);
  [first, second, theirs] = [
    await newCampaign(mine),
    await newCampaign(mine),
    await newCampaign(other),
  ];
});
const UNKNOWN = '01950000-0000-7000-8000-0000000000ff';
const address = (campaign: string, content?: string) =>
  `https://sunrise.example.com/?ref=mine&utm_campaign=${campaign}${content === undefined ? '' : `&utm_content=${content}`}#book`;
const find = (url: string, businessId = mine) =>
  inBusiness(businessId, (ctx) => findCampaignSource(ctx, url));

describe('findCampaignSource', () => {
  it('finds the campaign and the ad', async () => {
    expect(await find(address(first.campaignId, first.adId))).toEqual(first);
  });

  it('finds the campaign alone when the ad is external, unknown or missing', async () => {
    const source = { campaignId: first.campaignId, adId: null };
    expect(await find(address(first.campaignId, 'blue-banner'))).toEqual(source);
    expect(await find(address(first.campaignId, UNKNOWN))).toEqual(source);
    expect(await find(address(first.campaignId))).toEqual(source);
  });

  it('finds the campaign through the ad when the address has a utm_campaign of its own', async () => {
    expect(await find(address('January', first.adId))).toEqual(first);
    expect(await find(address(UNKNOWN, first.adId))).toEqual(first);
  });

  it('says nothing when the two are of different campaigns', async () => {
    expect(await find(address(first.campaignId, second.adId))).toBeNull();
  });

  it('never finds another business’s campaign or ad', async () => {
    expect(await find(address(theirs.campaignId, theirs.adId))).toBeNull();
    expect(await find(address('January', theirs.adId))).toBeNull();
    // Theirs changes nothing about ours, and is there for them.
    expect(await find(address(first.campaignId, theirs.adId))).toEqual({
      campaignId: first.campaignId,
      adId: null,
    });
    expect(await find(address(theirs.campaignId, theirs.adId), other)).toEqual(theirs);
  });

  it('answers an address without our tags without a business or a query', async () => {
    const ctx = runWithContext({ requestId: 'none', actorType: 'system', database }, getContext);
    expect(await findCampaignSource(ctx, 'https://a.example/?utm_campaign=January')).toBeNull();
    // With an ID, a context without a business is refused.
    await expect(findCampaignSource(ctx, address(UNKNOWN))).rejects.toThrow(/No business/);
  });
});
