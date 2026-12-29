/**
 * Segments over 50,000 contacts (Week 5): the count with the first page stays under about 300 ms on a developer's
 * machine. In a throwaway database, dropped at the end. The statistics are refreshed after the contacts are added, as
 * autovacuum does within about a minute of an import (migration day32_contact_statistics).
 */
import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { SegmentRules } from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import { createTemporaryDatabase } from '@marketing-os/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asSystemTest } from '../test/support.js';
import { createSegments } from './service.js';

const SIZE = 50_000;
const CHUNK = 5_000;
/** CI machines are shared and slower. */
const BUDGET_MS = process.env.CI === undefined ? 300 : 1_500;
const OWNER = 'gw-segments-perf';

const temporary = await createTemporaryDatabase(process.env.DATABASE_URL, 'perf');
const database = createDatabase({ connectionString: temporary.connectionString });
let businessId: string;
let tagId: string;
const run = <T>(work: () => Promise<T>) => asSystemTest(database, businessId, work);

beforeAll(async () => {
  const owner = await database.identity.syncUser({
    provider: 'test',
    providerUserId: OWNER,
    email: `${OWNER}@example.com`,
    name: 'Segments performance',
  });
  businessId = (
    await database.identity.createBusinessWithOwner(owner.id, { name: OWNER, slug: OWNER })
  ).id;
  await run(async () => {
    const { db } = getContext();
    const tag = await db.contactTag.create({ data: { businessId, name: 'VIP', nameKey: 'vip' } });
    tagId = tag.id;
    for (let at = 0; at < SIZE; at += CHUNK) {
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
  await temporary.analyze();
}, 180_000);
afterAll(async () => {
  await database.close();
  await temporary.drop();
}, 180_000);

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

  it('stays within the budget', { timeout: 180_000 }, async () => {
    let report = await measure();
    const slow = () => Object.values(report).some(({ fastest }) => fastest >= BUDGET_MS);
    // Slow because the machine is busy (other test files): measure again. A query that is slow by itself stays slow
    // and fails.
    for (let again = 0; slow() && again < 3; again += 1) {
      await sleep(10_000);
      report = await measure();
    }
    for (const [name, { fastest }] of Object.entries(report)) {
      expect(fastest, name).toBeLessThan(BUDGET_MS);
    }
  });
});
