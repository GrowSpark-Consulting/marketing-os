/**
 * Segments over 50,000 contacts (Week 5): the count with the first page stays under about 300 ms on a developer's
 * machine. The business is made once and used again by later runs, so the local database does not grow each time.
 * Right after a large import PostgreSQL plans with old statistics until autovacuum refreshes them (about a minute,
 * migration day32_contact_statistics): a run that has just added the contacts waits longer before measuring again.
 */
import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { SegmentRules } from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asSystemTest, testDatabase } from '../test/support.js';
import { createSegments } from './service.js';

const SIZE = 50_000;
const CHUNK = 5_000;
/** CI machines are shared and slower. */
const BUDGET_MS = process.env.CI === undefined ? 300 : 1_500;
const OWNER = 'gw-segments-perf-v1';

const database = testDatabase();
let businessId: string;
let tagId: string;
let justSeeded = false;
const run = <T>(work: () => Promise<T>) => asSystemTest(database, businessId, work);

beforeAll(async () => {
  const owner = await database.identity.syncUser({
    provider: 'test',
    providerUserId: OWNER,
    email: `${OWNER}@example.com`,
    name: 'Segments performance',
  });
  const [existing] = await database.identity.listBusinessesForUser(owner.id);
  businessId =
    existing?.businessId ??
    (await database.identity.createBusinessWithOwner(owner.id, { name: OWNER, slug: OWNER })).id;
  await run(async () => {
    const { db } = getContext();
    const tag =
      (await db.contactTag.findFirst({ where: { nameKey: 'vip' } })) ??
      (await db.contactTag.create({ data: { businessId, name: 'VIP', nameKey: 'vip' } }));
    tagId = tag.id;
    for (let at = await db.contact.count(); at < SIZE; at += CHUNK) {
      justSeeded = true;
      const rows = Array.from({ length: CHUNK }, (_, i) => ({ id: randomUUIDv7(), n: at + i }));
      const touches = rows.map(({ id, n }) => ({
        id: randomUUIDv7(),
        businessId,
        contactId: id,
        source: n % 3 === 0 ? ('meta_lead_ad' as const) : ('website_form' as const),
        ref: `perf:${String(n)}`,
        occurredAt: new Date(Date.now() - (n % 200) * 86_400_000),
      }));
      await db.$transaction(
        async (tx) => {
          await tx.contact.createMany({
            data: rows.map(({ id, n }, i) => ({
              id,
              businessId,
              name: `Person ${String(n)}`,
              phone: `+9190${String(10_000_000 + n)}`,
              email: n % 2 === 0 ? `perf${String(n)}@example.com` : null,
              city: ['Chennai', 'Mumbai', 'Pune', 'Delhi', null][n % 5] ?? null,
              source: n % 3 === 0 ? ('ad_lead' as const) : ('form' as const),
              leadStatus: n % 4 === 0 ? ('contacted' as const) : ('new' as const),
              createdByType: 'system' as const,
              firstTouchId: touches[i]?.id ?? null,
              lastTouchId: touches[i]?.id ?? null,
            })),
          });
          await tx.contactTouch.createMany({ data: touches });
          await tx.contactTagLink.createMany({
            data: rows
              .filter(({ n }) => n % 10 === 0)
              .map(({ id }) => ({ businessId, contactId: id, tagId })),
          });
          await tx.contactConsent.createMany({
            data: rows
              .filter(({ n }) => n % 2 === 0)
              .map(({ id }) => ({
                businessId,
                contactId: id,
                channel: 'whatsapp' as const,
                status: 'granted' as const,
                source: 'form' as const,
                recordedByType: 'system' as const,
              })),
          });
        },
        { timeout: 60_000 },
      );
    }
  });
}, 180_000);
afterAll(() => database.close());

describe('50,000 contacts: count and first page', () => {
  const cases = (): [string, SegmentRules][] => [
    ['city', { match: 'all', items: [{ field: 'city', op: 'is', values: ['chennai'] }] }],
    ['not a city', { match: 'all', items: [{ field: 'city', op: 'is_not', values: ['Pune'] }] }],
    ['without a tag', { match: 'all', items: [{ field: 'tag', op: 'none', tagIds: [tagId] }] }],
    [
      'Meta leads this quarter, not customers, or anyone tagged',
      {
        match: 'any',
        items: [
          {
            match: 'all',
            items: [
              { field: 'touch_source', touch: 'last', op: 'is', values: ['meta_lead_ad'] },
              {
                field: 'touch_date',
                touch: 'last',
                when: { op: 'within', amount: 90, unit: 'days' },
              },
              { field: 'lead_status', op: 'is_not', values: ['customer'] },
              { field: 'consent', channel: 'whatsapp', op: 'is', values: ['granted'] },
            ],
          },
          { field: 'tag', op: 'any', tagIds: [tagId] },
        ],
      },
    ],
  ];

  /** Fastest and median of five, per rule. The fastest is what the query costs; the median shows a busy machine. */
  async function measure() {
    const report: Record<string, { fastest: number; median: number }> = {};
    for (const [name, rules] of cases()) {
      const times: number[] = [];
      let count = 0;
      for (let i = 0; i < 5; i += 1) {
        // A new service each time: nothing comes from the 30-second memory.
        const started = performance.now();
        const preview = await run(() => createSegments().preview(rules));
        times.push(performance.now() - started);
        count = preview.count;
        expect(preview.contacts).toHaveLength(20);
      }
      expect(count).toBeGreaterThan(1_000);
      times.sort((a, b) => a - b);
      report[`${name} (${String(count)})`] = {
        fastest: Math.round(times[0] ?? 0),
        median: Math.round(times[2] ?? 0),
      };
    }
    // eslint-disable-next-line no-console -- the measured times, for the pull request
    console.info('segment preview, ms:', report);
    return report;
  }

  it('stays within the budget', { timeout: 420_000 }, async () => {
    let report = await measure();
    const slow = () => Object.values(report).some(({ fastest }) => fastest >= BUDGET_MS);
    // Slow because the machine is busy (other test files) or the statistics are still old: measure again. A query that
    // is slow by itself stays slow and fails.
    const [tries, pause] = justSeeded ? [5, 30_000] : [3, 10_000];
    for (let again = 0; slow() && again < tries; again += 1) {
      await sleep(pause);
      report = await measure();
    }
    for (const [name, { fastest }] of Object.entries(report)) {
      expect(fastest, name).toBeLessThan(BUDGET_MS);
    }
  });
});
