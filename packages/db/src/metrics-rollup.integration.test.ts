/**
 * The daily numbers of leads and customers (D45) on the real PostgreSQL, against a small business worked out by hand: days in
 * its timezone, first and last touch, currencies, what does not count, and that only changed days are worked out again.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase } from './database.js';
import type { TenantClient } from './tenant.js';

const database = createDatabase({ connectionString: process.env.DATABASE_URL ?? '' });
afterAll(() => database.close());
const store = database.metricsRollup;

async function newBusiness(): Promise<string> {
  const run = randomUUID();
  const user = await database.identity.syncUser({
    provider: 'test',
    providerUserId: run,
    email: `${run}@example.com`,
    name: 'Owner',
  });
  const business = await database.identity.createBusinessWithOwner(user.id, {
    name: 'Rollup',
    slug: `rollup-${run}`,
  });
  return business.id;
}

let id: string;
let db: TenantClient;
beforeEach(async () => {
  id = await newBusiness();
  db = database.forBusiness(id);
});

type Source = 'meta_lead_ad' | 'website_form' | 'import' | 'manual';
/** India is 5 h 30 min ahead of UTC. */
const india = (local: string) => new Date(`${local}+05:30`);

async function campaign(name: string): Promise<string> {
  const draft = await db.campaignDraft.create({
    data: {
      businessId: id,
      adAccountExternalId: '1',
      adAccountName: 'Ads',
      adAccountCurrency: 'INR',
      adAccountTimezone: 'Asia/Kolkata',
      schemaVersion: 1,
      createdByType: 'system',
    },
  });
  const { id: campaignId } = await db.campaign.create({
    data: {
      businessId: id,
      draftId: draft.id,
      status: 'active',
      name,
      goal: 'leads',
      leadMethod: 'instant_form',
      adAccountExternalId: '1',
      adAccountName: 'Ads',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      budgetType: 'daily',
      budgetMinor: 50_000n,
      budgetLevel: 'campaign',
      requestedByType: 'system',
    },
  });
  return campaignId;
}

async function contact(touches: [Source, string, string?][], more: object = {}): Promise<string> {
  const row = await db.contact.create({
    data: {
      businessId: id,
      phone: `+91${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`,
      source: 'manual',
      createdByType: 'system',
      ...more,
    },
  });
  const made: string[] = [];
  for (const [source, at, campaignId] of touches) {
    const touch = await db.contactTouch.create({
      data: {
        businessId: id,
        contactId: row.id,
        source,
        ref: randomUUID(),
        occurredAt: india(at),
        campaignId: campaignId ?? null,
      },
    });
    made.push(touch.id);
  }
  await db.contact.update({
    where: { id: row.id },
    data: { firstTouchId: made[0] ?? null, lastTouchId: made.at(-1) ?? null },
  });
  return row.id;
}

/** As the API does it: the status, the sale with the two touches it had then, and the timeline. */
async function status(
  contactId: string,
  from: 'new' | 'contacted',
  to: 'contacted' | 'customer',
  at: string,
  value?: [number, string],
) {
  const before = await db.contact.findFirstOrThrow({ where: { id: contactId } });
  await db.contact.update({
    where: { id: contactId },
    data: {
      leadStatus: to,
      ...(to === 'customer'
        ? {
            customerSince: india(at),
            customerValueMinor: BigInt(value?.[0] ?? 0),
            customerValueCurrency: value?.[1] ?? 'INR',
            customerFirstTouchId: before.firstTouchId,
            customerLastTouchId: before.lastTouchId,
          }
        : {}),
    },
  });
  await db.contactEvent.create({
    data: {
      businessId: id,
      contactId,
      type: 'lead_status.changed',
      actorType: 'system',
      data: { from, to },
      occurredAt: india(at),
    },
  });
}

/** `day metric source currency = value`, in order. */
async function rows(campaigns: Record<string, string> = {}): Promise<string[]> {
  const all = await db.businessMetricDaily.findMany({ where: { module: 'contacts' } });
  return all
    .map((row) =>
      [
        row.date.toISOString().slice(0, 10),
        row.metric,
        row.source ?? '-',
        ...(row.campaignId === null ? [] : [campaigns[row.campaignId] ?? '?']),
        ...(row.currency === null ? [] : [row.currency]),
        '=',
        String(row.value),
      ].join(' '),
    )
    .sort();
}
const marks = () => db.metricsRefreshMark.count();

describe('the daily numbers', () => {
  it('count leads, contacted and customers on the days of the business, for the first and the last touch', async () => {
    const diwali = await campaign('Diwali');
    // Twice a lead: from the campaign just before midnight, from the website just after it.
    const twice = await contact([
      ['meta_lead_ad', '2027-01-04T23:59:59', diwali],
      ['website_form', '2027-01-05T00:00:00'],
    ]);
    await status(twice, 'new', 'contacted', '2027-01-05T10:00:00');
    await status(twice, 'contacted', 'customer', '2027-01-07T23:30:00', [150_000, 'INR']);
    const straight = await contact([['website_form', '2027-01-05T12:00:00']]);
    await status(straight, 'new', 'customer', '2027-01-05T13:00:00', [2_000, 'USD']);
    // Imported: no lead, and nobody was contacted who asked something; a customer once somebody says so.
    const imported = await contact([['import', '2027-01-05T09:00:00']], { source: 'import' });
    await status(imported, 'new', 'customer', '2027-01-05T14:00:00', [0, 'INR']);

    expect(await store.refresh(id)).toBeGreaterThan(0);
    expect(await rows({ [diwali]: 'Diwali' })).toEqual([
      '2027-01-04 leads meta_lead_ad Diwali = 1',
      '2027-01-05 contacted_first meta_lead_ad Diwali = 1',
      '2027-01-05 contacted_first website_form = 1',
      '2027-01-05 contacted_last website_form = 2',
      '2027-01-05 customers_first import = 1',
      '2027-01-05 customers_first website_form = 1',
      '2027-01-05 customers_last import = 1',
      '2027-01-05 customers_last website_form = 1',
      '2027-01-05 leads website_form = 2',
      '2027-01-05 revenue_first website_form USD = 2000',
      '2027-01-05 revenue_last website_form USD = 2000',
      '2027-01-07 customers_first meta_lead_ad Diwali = 1',
      '2027-01-07 customers_last website_form = 1',
      '2027-01-07 revenue_first meta_lead_ad Diwali INR = 150000',
      '2027-01-07 revenue_last website_form INR = 150000',
    ]);
  });

  it('leave out who was a customer already when they were imported, and who is deleted or being erased', async () => {
    await contact([['import', '2027-01-05T09:00:00']], {
      source: 'import',
      leadStatus: 'customer',
      customerSince: india('2027-01-05T09:00:00'),
      customerValueMinor: 100n,
      customerValueCurrency: 'INR',
    });
    const gone = await contact([['website_form', '2027-01-05T09:00:00']]);
    const erased = await contact([['website_form', '2027-01-05T09:00:00']]);
    await store.refresh(id);
    expect(await rows()).toEqual(['2027-01-05 leads website_form = 2']);

    await db.contact.update({ where: { id: gone }, data: { deletedAt: new Date() } });
    await db.contact.update({ where: { id: erased }, data: { eraseRequestedAt: new Date() } });
    await store.refresh(id);
    expect(await rows()).toEqual([]);
    await db.contact.update({ where: { id: gone }, data: { deletedAt: null } });
    await store.refresh(id);
    expect(await rows()).toEqual(['2027-01-05 leads website_form = 1']);
  });

  it('follow a corrected value and a status that is taken back', async () => {
    const who = await contact([['manual', '2027-01-05T09:00:00']]);
    await status(who, 'new', 'customer', '2027-01-06T09:00:00', [5_000, 'INR']);
    await store.refresh(id);
    await db.contact.update({ where: { id: who }, data: { customerValueMinor: 7_000n } });
    expect(await store.refresh(id)).toBe(1);
    expect(await rows()).toContain('2027-01-06 revenue_last manual INR = 7000');
    await db.contact.update({
      where: { id: who },
      data: {
        leadStatus: 'lost',
        customerSince: null,
        customerValueMinor: null,
        customerValueCurrency: null,
        customerFirstTouchId: null,
        customerLastTouchId: null,
      },
    });
    await store.refresh(id);
    expect((await rows()).filter((row) => /customers|revenue/.test(row))).toEqual([]);
  });
});

describe('a refresh', () => {
  it('works out only the days that changed, and gives the same rows when it runs again', async () => {
    // A new business has nothing to work out; its first change marks a day.
    expect(await store.refresh(id)).toBe(0);
    await contact([['website_form', '2027-01-05T09:00:00']]);
    expect(await marks()).toBeGreaterThan(0);
    expect(await store.refresh(id)).toBe(1);
    expect(await marks()).toBe(0);
    const before = await db.businessMetricDaily.findMany();
    expect(await store.refresh(id)).toBe(0);
    await contact([['website_form', '2027-01-08T09:00:00']]);
    expect(await store.refresh(id)).toBe(1);
    // The other day's row was not written again.
    const day = new Date('2027-01-05T00:00:00Z');
    expect(await db.businessMetricDaily.findMany({ where: { date: day } })).toEqual(before);

    const once = await rows();
    const now = india('2027-01-08T12:00:00');
    expect(await store.refresh(id, { lastDays: 7, now })).toBe(7);
    expect(await store.refresh(id, { lastDays: 7, now })).toBe(7);
    expect(await rows()).toEqual(once);
  });

  it('counts every lead once when leads arrive and refreshes run at the same time', async () => {
    await Promise.all(
      Array.from({ length: 12 }, async (_, i) => {
        await contact([['website_form', `2027-01-05T09:00:${String(i).padStart(2, '0')}`]]);
        await store.refresh(id);
      }),
    );
    await store.refresh(id);
    expect(await rows()).toEqual(['2027-01-05 leads website_form = 12']);
  });

  it('works out every day again when the timezone of the business changes', async () => {
    await contact([['website_form', '2027-01-05T02:00:00']]);
    await store.refresh(id);
    expect(await rows()).toEqual(['2027-01-05 leads website_form = 1']);
    await db.business.update({ where: { id }, data: { timezone: 'Europe/London' } });
    expect(await store.refresh(id)).toBe('all');
    expect(await rows()).toEqual(['2027-01-04 leads website_form = 1']);
  });

  it('never touches another business', async () => {
    const other = database.forBusiness(await newBusiness());
    await contact([['website_form', '2027-01-05T09:00:00']]);
    await store.refresh(id);
    expect(await other.businessMetricDaily.count()).toBe(0);
    await contact([['website_form', '2027-01-05T09:00:00']]);
    await store.refresh((await other.business.findFirstOrThrow()).id);
    expect(await marks()).toBeGreaterThan(0);
  });
});
