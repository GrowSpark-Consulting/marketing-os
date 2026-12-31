/**
 * Website module, day 28 (review F11): `form.privacy_cleanup` clears a visitor's IP address and browser 90 days after the
 * submission, keeps the answers, and moves its own task to the day the next one is due; with none left it ends.
 */
import { randomUUIDv7 } from 'node:crypto';
import { getContext } from '@marketing-os/core';
import { formPrivacyCleanupJob, scheduleTask } from '@marketing-os/queue';
import { afterAll, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../../test/brain-harness.js';
import { formPrivacyCleanupHandler } from './forms.js';

const { database, createBusiness, as, run, base } = createBrainHarness('form-privacy');
afterAll(() => database.close());

const NOW = new Date('2027-04-01T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const handler = formPrivacyCleanupHandler({ now: () => NOW });

async function setUp(business: TestBusiness, ages: number[]) {
  return as(business, async () => {
    const db = getContext().db;
    const site = await db.site.create({
      data: {
        businessId: business.businessId,
        name: 'Clinic',
        slug: `clinic-${randomUUIDv7().slice(-8)}`,
        theme: { primaryColor: '#0f6cbd', accentColor: '#c4314b', font: 'inter', logo: null },
      },
    });
    const form = await db.form.create({
      data: {
        businessId: business.businessId,
        name: 'Book',
        fields: [],
        submitLabel: 'Send',
        successMessage: 'Thanks',
      },
    });
    for (const days of ages) {
      await db.formSubmission.create({
        data: {
          businessId: business.businessId,
          submissionId: randomUUIDv7(),
          formId: form.id,
          siteId: site.id,
          pagePath: '/offers/check-up',
          answers: [{ fieldId: 'name', label: 'Name', value: `Visitor ${String(days)}` }],
          outcome: 'no_contact',
          ip: '203.0.113.7',
          userAgent: 'Test browser',
          createdAt: new Date(NOW.getTime() - days * DAY),
        },
      });
    }
  });
}

async function task(business: TestBusiness) {
  return as(business, () =>
    getContext().db.$transaction((tx) =>
      scheduleTask(
        tx,
        formPrivacyCleanupJob,
        { businessId: business.businessId, correlationId: 'corr-privacy' },
        { runAt: NOW, module: 'website', title: 'Clear IP addresses', hidden: true },
      ),
    ),
  );
}

const rows = (business: TestBusiness) =>
  as(business, () =>
    getContext().db.formSubmission.findMany({
      orderBy: { createdAt: 'asc' },
      select: { ip: true, userAgent: true, answers: true },
    }),
  );

describe('form.privacy_cleanup', () => {
  it('clears addresses older than 90 days, keeps the answers, and runs again when the next one is due', async () => {
    const business = await createBusiness('privacy');
    await setUp(business, [120, 91, 30]);
    const scheduled = await task(business);
    const result = await run<{ cleared: number; nextRunAt: string | null }>(
      handler,
      { ...base(business), scheduledTaskId: scheduled.taskId },
      undefined,
      scheduled.jobId,
    );
    expect(result.cleared).toBe(2);
    expect(result.nextRunAt).toBe(
      new Date(NOW.getTime() + 60 * DAY + 60 * 60 * 1000).toISOString(),
    );
    const after = await rows(business);
    expect(after.map((r) => [r.ip, r.userAgent])).toEqual([
      [null, null],
      [null, null],
      ['203.0.113.7', 'Test browser'],
    ]);
    expect(after.every((r) => Array.isArray(r.answers) && r.answers.length === 1)).toBe(true);
    const repeated = await as(business, () =>
      getContext().db.scheduledTask.findFirst({ where: { id: scheduled.taskId } }),
    );
    expect(repeated).toMatchObject({ status: 'scheduled' });
  });

  it('ends when nothing is left to clear', async () => {
    const business = await createBusiness('privacy-done');
    await setUp(business, [100]);
    const scheduled = await task(business);
    const result = await run<{ cleared: number; nextRunAt: string | null }>(
      handler,
      { ...base(business), scheduledTaskId: scheduled.taskId },
      undefined,
      scheduled.jobId,
    );
    expect(result).toEqual({ cleared: 1, nextRunAt: null });
  });
});
