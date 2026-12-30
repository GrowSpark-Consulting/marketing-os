/** How the daily numbers get filled (D45, D46): by a new lead, by a module's report, and every night. */
import { randomUUID } from 'node:crypto';
import type { ModuleMetrics } from '@marketing-os/contracts';
import { getContext, noopErrorReporter } from '@marketing-os/core';
import { eventHandlers } from '@marketing-os/queue';
import { deliverOutbox } from '@marketing-os/queue/testing';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { contacts } from './contacts-service.js';
import { createMetricsRollups, reportModuleMetrics } from './metrics-rollups.js';
import {
  asSystemTest,
  createTestBusiness,
  silentLogger,
  testDatabase,
  type TestBusiness,
} from './test/support.js';

const database = testDatabase();
afterAll(() => database.close());

let business: TestBusiness;
let clock: { now: Date };
beforeEach(async () => {
  business = await createTestBusiness(database, 'rollups');
  // 23:50 in India.
  clock = { now: new Date('2027-01-05T18:20:00.000Z') };
});
const rollups = createMetricsRollups({ store: database.metricsRollup, now: () => clock.now });
const within = <T>(work: () => Promise<T>, id = business.businessId) =>
  asSystemTest(database, id, work);

async function deliver() {
  const jobs = [
    ...eventHandlers([...rollups.consumers], () => clock.now),
    rollups.nightlyHandler(),
  ];
  const runtime = { database, logger: silentLogger, errorReporter: noopErrorReporter };
  while ((await deliverOutbox(business.businessId, jobs, runtime, () => clock.now)) > 0);
}
const rows = (module: string) =>
  within(async () =>
    (
      await getContext().db.businessMetricDaily.findMany({
        where: { module },
        orderBy: { series: 'asc' },
      })
    ).map((row) => [row.date.toISOString().slice(0, 10), row.series, Number(row.value)]),
  );
const nightly = () =>
  within(() =>
    getContext().db.scheduledTask.findMany({ where: { kind: 'metrics.nightly_refresh' } }),
  );
const lead = () =>
  within(() =>
    contacts.fromWebsiteForm(
      getContext(),
      {
        submissionId: randomUUID(),
        siteId: randomUUID(),
        formId: randomUUID(),
        formName: 'Ask us',
        pagePath: '/',
        fields: [{ label: 'Email', value: `${randomUUID()}@example.com`, contactField: 'email' }],
        consents: [],
        ip: '203.0.113.7',
        userAgent: 'test',
      },
      { now: () => clock.now },
    ),
  );

describe('a new lead', () => {
  it('is in the numbers of its day once, and starts the nightly refresh', async () => {
    await lead();
    await deliver();
    expect(await rows('contacts')).toEqual([['2027-01-05', 'leads|website_form||', 1]]);
    await within(() => getContext().db.outboxEvent.updateMany({ data: { sentAt: null } }));
    await lead();
    await deliver();
    expect(await rows('contacts')).toEqual([['2027-01-05', 'leads|website_form||', 2]]);
    // 03:30 in India, once.
    const at = new Date('2027-01-05T22:00:00.000Z');
    expect(await nightly()).toMatchObject([{ status: 'scheduled', hidden: true, runAt: at }]);

    clock.now = at;
    // Something the marks do not know of: the night puts it right.
    await within(() => getContext().db.businessMetricDaily.updateMany({ data: { value: 99n } }));
    await deliver();
    expect(await rows('contacts')).toEqual([['2027-01-05', 'leads|website_form||', 2]]);
    expect(await nightly()).toMatchObject([
      { status: 'scheduled', runAt: new Date('2027-01-06T22:00:00.000Z') },
    ]);
  });
});

describe('the numbers of a module', () => {
  const report = (more: Partial<ModuleMetrics>, id?: string) =>
    within(
      () =>
        getContext().db.$transaction((tx) =>
          reportModuleMetrics(tx, {
            module: 'messaging',
            date: '2027-01-05',
            asOf: '2027-01-05T10:00:00.000Z',
            metrics: [
              { key: 'sent', value: 10 },
              { key: 'spend', value: 500, currency: 'INR' },
              { key: 'spend', value: 7, currency: 'USD' },
            ],
            ...more,
          }),
        ),
      id,
    );

  it('are the newest report of the day, however often and in whatever order reports come', async () => {
    await report({});
    await report({});
    await deliver();
    const first = [
      ['2027-01-05', 'sent|||', 10],
      ['2027-01-05', 'spend|||INR', 500],
      ['2027-01-05', 'spend|||USD', 7],
    ];
    expect(await rows('messaging')).toEqual(first);

    await report({ asOf: '2027-01-05T09:00:00.000Z', metrics: [{ key: 'sent', value: 4 }] });
    await deliver();
    expect(await rows('messaging')).toEqual(first);

    await report({ asOf: '2027-01-05T12:00:00.000Z', metrics: [{ key: 'sent', value: 25 }] });
    await report({ date: '2027-01-06', metrics: [{ key: 'sent', value: 1 }] });
    await deliver();
    expect(await rows('messaging')).toEqual([
      ['2027-01-05', 'sent|||', 25],
      ['2027-01-06', 'sent|||', 1],
      ['2027-01-05', 'spend|||INR', 500],
      ['2027-01-05', 'spend|||USD', 7],
    ]);
  });

  it('are refused at once when we do not know them, and a report belongs to its own business', async () => {
    await expect(report({ metrics: [{ key: 'visitors', value: 1 }] })).rejects.toThrow();
    const other = await createTestBusiness(database, 'rollups-other');
    await report({}, other.businessId);
    await deliver();
    expect(await rows('messaging')).toEqual([]);
  });

  it('survive the refresh of leads and customers', async () => {
    await report({ metrics: [{ key: 'sent', value: 3 }] });
    await deliver();
    await within(() =>
      database.metricsRollup.refresh(business.businessId, { lastDays: 7, now: clock.now }),
    );
    expect(await rows('messaging')).toEqual([['2027-01-05', 'sent|||', 3]]);
  });
});
