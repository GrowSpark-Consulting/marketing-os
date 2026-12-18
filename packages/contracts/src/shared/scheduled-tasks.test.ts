import { describe, expect, it } from 'vitest';
import {
  listScheduledTasksQuerySchema,
  rescheduleTaskRequestSchema,
  scheduledTaskSchema,
} from './scheduled-tasks.js';

const ID = '01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1a';

describe('scheduled-task registry (V1 plan 3.7)', () => {
  it('parses a repeating task created by the AI with a pending approval', () => {
    expect(
      scheduledTaskSchema.safeParse({
        id: ID,
        module: 'social',
        kind: 'social.publish',
        title: 'Publish post: Diwali offer',
        status: 'scheduled',
        runAt: '2026-12-20T03:30:00.000Z',
        repeat: { pattern: '0 9 * * 1' },
        timezone: 'Asia/Kolkata',
        nextRunAt: '2026-12-20T03:30:00.000Z',
        lastRunAt: null,
        lastResult: null,
        failureReason: null,
        createdBy: { type: 'ai', userId: null, name: null },
        approval: { id: ID, status: 'pending' },
        createdAt: '2026-12-18T10:00:00.000Z',
        updatedAt: '2026-12-18T10:00:00.000Z',
      }).success,
    ).toBe(true);
  });

  it('filters: known module and status, from before to', () => {
    expect(listScheduledTasksQuerySchema.parse({ module: 'brain', createdBy: 'ai' }).limit).toBe(
      20,
    );
    expect(listScheduledTasksQuerySchema.safeParse({ module: 'crm' }).success).toBe(false);
    expect(
      listScheduledTasksQuerySchema.safeParse({
        from: '2026-12-20T00:00:00.000Z',
        to: '2026-12-19T00:00:00.000Z',
      }).success,
    ).toBe(false);
  });

  it('reschedule takes a UTC time and an optional 5-field cron pattern', () => {
    expect(
      rescheduleTaskRequestSchema.safeParse({ runAt: '2026-12-20T03:30:00.000Z' }).success,
    ).toBe(true);
    expect(
      rescheduleTaskRequestSchema.safeParse({ runAt: '2026-12-20T03:30:00.000Z', pattern: '* * *' })
        .success,
    ).toBe(false);
  });
});
