/**
 * Contacts, consent audit and dashboards of a business with 50,000 contacts (Week 5): each answer, through the real app,
 * stays within its budget. The budgets and the times measured are in docs/ops/performance.md; segments and the import
 * have tests of their own. Every contact came through a touch and three of four had their status changed, with ads for 90 days,
 * so the main dashboard (Week 8) has as much to add up as it ever will. In a throwaway database, dropped at the end; statistics are refreshed after the contacts are
 * added, as autovacuum does within about a minute of an import.
 */
import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MainDashboard } from '@marketing-os/contracts';
import type { TenantClient } from '@marketing-os/db';
import { createTemporaryDatabase } from '@marketing-os/db/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from '../test/accounts-harness.js';

const SIZE = 50_000;
const CHUNK = 5_000;
const CAMPAIGNS = 40;
const DAYS = 90;
const DAY_MS = 86_400_000;
/** On a developer's machine. CI machines are shared and slower. */
const budget = (ms: number) => (process.env.CI === undefined ? ms : ms * 5);

const temporary = await createTemporaryDatabase(process.env.DATABASE_URL, 'contacts');
const h = createHarness({ meta: true, connectionString: temporary.connectionString });
const owner = h.user('perf-owner');
let businessId: string;
let tagId: string;
let contactId: string;
const campaignIds: string[] = [];

const CITIES = ['Chennai', 'Mumbai', 'Pune', 'Delhi', null];
const STATUSES = ['new', 'contacted', 'customer', 'lost'] as const;

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Contacts perf')).id;
  const db = h.database.forBusiness(businessId);
  tagId = (await db.contactTag.create({ data: { businessId, name: 'VIP', nameKey: 'vip' } })).id;
  const now = Date.now();
  await createCampaigns(db, now);
  for (let at = 0; at < SIZE; at += CHUNK) {
    const rows = Array.from({ length: CHUNK }, (_, i) => ({ id: randomUUIDv7(), n: at + i }));
    contactId = rows[0]?.id ?? '';
    await db.$transaction(
      async (tx) => {
        await tx.contact.createMany({
          data: rows.map(({ id, n }) => {
            const leadStatus = STATUSES[n % 4] ?? 'new';
            return {
              id,
              businessId,
              name: `Person ${String(n)}`,
              phone: `+9190${String(10_000_000 + n)}`,
              email: n % 2 === 0 ? `perf${String(n)}@example.com` : null,
              city: CITIES[n % 5] ?? null,
              source: n % 3 === 0 ? ('ad_lead' as const) : ('form' as const),
              leadStatus,
              ...(leadStatus === 'customer'
                ? {
                    customerValueMinor: 150_000n,
                    customerValueCurrency: 'INR',
                    customerSince: new Date(now - (n % 60) * DAY_MS),
                  }
                : {}),
              createdByType: 'system' as const,
              createdAt: new Date(now - (n % 200) * DAY_MS),
            };
          }),
        });
        await tx.contactTagLink.createMany({
          data: rows
            .filter(({ n }) => n % 10 === 0)
            .map(({ id }) => ({ businessId, contactId: id, tagId })),
        });
        await tx.contactConsent.createMany({
          data: rows.flatMap(({ id, n }) =>
            (['whatsapp', 'email'] as const)
              .filter((_, i) => (n + i) % 2 === 0)
              .map((channel) => ({
                businessId,
                contactId: id,
                channel,
                status: n % 9 === 0 ? ('withdrawn' as const) : ('granted' as const),
                source: n % 3 === 0 ? ('ad_lead' as const) : ('form' as const),
                recordedAt: new Date(now - (n % 400) * DAY_MS),
                recordedByType: 'system' as const,
              })),
          ),
        });
        // One touch each, and what became of them a day later.
        await tx.contactTouch.createMany({
          data: rows.map(({ id, n }) => ({
            businessId,
            contactId: id,
            source: n % 3 === 0 ? ('meta_lead_ad' as const) : ('website_form' as const),
            ref: id,
            campaignId: n % 3 === 0 ? (campaignIds[n % CAMPAIGNS] ?? null) : null,
            occurredAt: new Date(now - (n % 200) * DAY_MS),
          })),
        });
        await tx.contactEvent.createMany({
          data: rows
            .filter(({ n }) => STATUSES[n % 4] !== 'new')
            .map(({ id, n }) => ({
              businessId,
              contactId: id,
              type: 'lead_status.changed',
              data: { from: 'new', to: STATUSES[n % 4] ?? 'new' },
              occurredAt: new Date(now - (n % 200) * DAY_MS + 3_600_000),
              actorType: 'system' as const,
            })),
        });
      },
      { timeout: 60_000 },
    );
  }

  await temporary.analyze();
}, 300_000);

async function createCampaigns(db: TenantClient, now: number) {
  const account = { adAccountExternalId: '501', currency: 'INR' };
  for (let c = 0; c < CAMPAIGNS; c += 1) {
    const draft = await db.campaignDraft.create({
      data: {
        businessId,
        adAccountExternalId: '501',
        adAccountName: 'Ads',
        adAccountCurrency: 'INR',
        adAccountTimezone: 'Asia/Kolkata',
        schemaVersion: 1,
        createdByType: 'system',
      },
    });
    const metaCampaignId = String(9_000_000 + c);
    const campaign = await db.campaign.create({
      data: {
        businessId,
        draftId: draft.id,
        status: 'active',
        name: `Campaign ${String(c)}`,
        goal: 'leads',
        leadMethod: 'instant_form',
        ...account,
        timezone: 'Asia/Kolkata',
        adAccountName: 'Ads',
        budgetMinor: 50_000n,
        budgetType: 'daily',
        budgetLevel: 'campaign',
        requestedByType: 'system',
        metaCampaignId,
        activatedAt: new Date(now - DAYS * DAY_MS),
      },
    });
    campaignIds.push(campaign.id);
    // The campaign and three ads, every day.
    await db.adMetricsDaily.createMany({
      data: Array.from({ length: DAYS }, (_, d) => d).flatMap((d) =>
        [0, 1, 2, 3].map((ad) => ({
          businessId,
          ...account,
          campaignId: campaign.id,
          level: ad === 0 ? ('campaign' as const) : ('ad' as const),
          metaObjectId: ad === 0 ? metaCampaignId : `${metaCampaignId}${String(ad)}`,
          date: new Date(new Date(now - d * DAY_MS).toISOString().slice(0, 10)),
          spendMinor: 45_000n,
          impressions: 9_000n,
          reach: 6_000n,
          clicks: 300n,
          linkClicks: 200n,
          leads: 5,
          ctr: 0,
          cpmMinor: 0n,
          frequency: 0,
          syncedAt: new Date(now),
        })),
      ),
    });
  }
}
afterAll(async () => {
  await h.close();
  await temporary.drop();
}, 180_000);

describe('50,000 contacts', () => {
  const day = (ago: number) => new Date(Date.now() - ago * DAY_MS).toISOString().slice(0, 10);
  const cases = (): [name: string, path: string, budgetMs: number][] => [
    ['list, first page', '/contacts?limit=50', 300],
    ['search a name', '/contacts?q=person%2049', 300],
    ['search one person', '/contacts?q=perf49998', 300],
    ['search part of a phone number', '/contacts?q=10049', 300],
    ['search that finds nobody', '/contacts?q=zebra', 300],
    [
      'open leads of a city, 30 days',
      `/contacts?leadStatus=new&city=pune&createdFrom=${day(30)}`,
      300,
    ],
    ['with a tag', `/contacts?tag=${tagId}`, 300],
    ['one contact', `/contacts/${contactId}`, 150],
    ['tags with counts', '/contacts/tags', 300],
    ['consent audit', '/contacts/consent-audit', 1_000],
    ['dashboard summary', '/dashboard/summary', 300],
    ['main dashboard, 90 days', `/dashboard?from=${day(89)}&to=${day(0)}`, 300],
    [
      'main dashboard, first touch',
      `/dashboard?from=${day(89)}&to=${day(0)}&attribution=first`,
      300,
    ],
    ['main dashboard, what to do today', '/dashboard/actions', 300],
    [`Meta dashboard, ${String(CAMPAIGNS)} campaigns`, '/meta/dashboard', 500],
  ];

  /** Fastest and median of five. The fastest is what the answer costs; the median shows a busy machine. */
  async function measure() {
    const report: Record<string, { fastest: number; median: number; budget: number }> = {};
    for (const [name, path, ms] of cases()) {
      const times: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const started = performance.now();
        const res = await request(h.app)
          .get(`/api/v1/businesses/${businessId}${path}`)
          .set('Authorization', `Bearer ${owner.token}`);
        times.push(performance.now() - started);
        expect(res.status, `${name}: ${JSON.stringify(res.body)}`).toBe(200);
        // A fast empty answer proves nothing.
        const rows = (res.body as { data?: unknown[] }).data;
        if (rows !== undefined) expect(rows.length > 0, name).toBe(!path.includes('zebra'));
      }
      times.sort((a, b) => a - b);
      report[name] = {
        fastest: Math.round(times[0] ?? 0),
        median: Math.round(times[2] ?? 0),
        budget: budget(ms),
      };
    }
    // eslint-disable-next-line no-console -- the measured times, for docs/ops/performance.md
    console.table(report);
    return report;
  }

  it(
    'works out every day the first time the dashboard is opened',
    { timeout: 60_000 },
    async () => {
      const started = performance.now();
      const res = await request(h.app)
        .get(`/api/v1/businesses/${businessId}/dashboard?from=${day(89)}&to=${day(0)}`)
        .set('Authorization', `Bearer ${owner.token}`);
      const took = Math.round(performance.now() - started);
      // eslint-disable-next-line no-console -- as below
      console.log(`main dashboard, the first time: ${String(took)} ms`);
      expect(res.status).toBe(200);
      // The touches of 90 of 200 days, today included.
      expect((res.body as MainDashboard).headline.leads.value).toBe((SIZE * 90) / 200);
      expect(took).toBeLessThan(budget(10_000));
    },
  );

  it('answers within the budgets', { timeout: 180_000 }, async () => {
    let report = await measure();
    const slow = () => Object.values(report).some((r) => r.fastest >= r.budget);
    // Slow because the machine is busy: measure again. What is slow by itself stays slow and fails.
    for (let again = 0; slow() && again < 3; again += 1) {
      await sleep(10_000);
      report = await measure();
    }
    for (const [name, r] of Object.entries(report)) {
      expect(r.fastest, name).toBeLessThan(r.budget);
    }
  });
});
