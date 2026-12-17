import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEndpoints } from '@/lib/api/endpoints';
import {
  aiAllowanceReached,
  aiConfirmEstimate,
  aiRateLimitRetryAfter,
  ApiRequestError,
  isAiPaused,
} from '@/lib/api/errors';
import { accountHandlers } from './accounts';
import { aiHandlers, getMockAi, MOCK_JOB_TIMING } from './ai';
import { resetMockDb, type MockDb } from './db';

const server = setupServer(...accountHandlers, ...aiHandlers);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterAll(() => {
  server.close();
});

let db: MockDb;
const timing = { ...MOCK_JOB_TIMING };
beforeEach(() => {
  db = resetMockDb();
});
afterEach(() => {
  Object.assign(MOCK_JOB_TIMING, timing);
});

const api = createEndpoints(() => Promise.resolve('mock-token'));

function businessNamed(name: string): string {
  const business = db.businesses.find((b) => b.name === name);
  if (!business) throw new Error(`No seeded business ${name}`);
  return business.id;
}

async function failure(promise: Promise<unknown>): Promise<ApiRequestError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof ApiRequestError)) throw new Error('Expected the request to fail');
  return error;
}

describe('mock AI API', () => {
  it('reports usage for the month in the business timezone, by feature and by day', async () => {
    const usage = await api.getAiUsage(businessNamed('Sunrise Dental'));
    expect(usage).toMatchObject({
      creditsUsed: 820,
      allowanceCredits: 1000,
      creditsRemaining: 180,
      percentUsed: 82,
      level: 'warning',
      aiPaused: false,
      timezone: 'Asia/Kolkata',
    });
    expect(usage.byFeature.map((f) => [f.task, f.credits])).toEqual([
      ['content.website', 400],
      ['content.blog', 300],
      ['messaging.reply', 120],
    ]);
    expect(usage.byDay.reduce((sum, d) => sum + d.credits, 0)).toBe(820);
    // Midnight in Kolkata is 18:30 UTC the day before.
    expect(usage.periodStart).toMatch(/T18:30:00\.000Z$/);
  });

  it('shows the reached level and an empty month', async () => {
    const cafe = await api.getAiUsage(businessNamed('Green Leaf Café'));
    expect([cafe.level, cafe.percentUsed, cafe.creditsRemaining]).toEqual(['reached', 103, 0]);
    const fitness = await api.getAiUsage(businessNamed('Metro Fitness'));
    expect([fitness.level, fitness.creditsUsed, fitness.byFeature]).toEqual(['ok', 0, []]);
  });

  it('estimates a heavy task, and blocks it once the allowance is reached', async () => {
    const dental = await api.estimateAi(businessNamed('Sunrise Dental'), {
      task: 'content.website',
      units: 3,
    });
    expect(dental).toMatchObject({
      taskLabel: 'Website builder',
      tier: 'heavy',
      maxUnits: 30,
      estimatedCredits: 300,
      percentOfAllowance: 30,
      creditsUsed: 820,
      allowanceCredits: 1000,
      requiresConfirmation: true,
      blocked: false,
    });
    const cafe = await api.estimateAi(businessNamed('Green Leaf Café'), { task: 'images.hero' });
    expect([cafe.level, cafe.blocked]).toEqual(['reached', true]);
    const light = await api.estimateAi(businessNamed('Green Leaf Café'), { task: 'ai.test' });
    expect([light.requiresConfirmation, light.blocked]).toEqual([false, false]);
  });

  it('answers 400 for an unknown task and for too many units', async () => {
    const id = businessNamed('Sunrise Dental');
    const unknown = await failure(api.estimateAi(id, { task: 'content.poems' }));
    expect(unknown.code).toBe('VALIDATION_ERROR');
    expect(unknown.details).toMatchObject({ issues: [{ path: 'task', code: 'unknown_task' }] });
    const tooMany = await failure(api.estimateAi(id, { task: 'images.hero', units: 5 }));
    expect(tooMany.details).toMatchObject({ issues: [{ path: 'units', code: 'too_big' }] });
  });

  it("keeps each user's 'don't remind me' choices, for roles that may change them", async () => {
    const dental = businessNamed('Sunrise Dental');
    await api.muteAiReminder(dental, 'content.website');
    expect((await api.listAiReminders(dental)).data).toMatchObject([
      { task: 'content.website', taskLabel: 'Website builder' },
    ]);
    expect((await api.estimateAi(dental, { task: 'content.website' })).requiresConfirmation).toBe(
      false,
    );
    await api.unmuteAiReminder(dental, 'content.website');
    expect((await api.listAiReminders(dental)).data).toEqual([]);

    const noNotice = await failure(api.muteAiReminder(dental, 'ai.test'));
    expect(noNotice.details).toMatchObject({ issues: [{ code: 'no_notice' }] });
    // You are a Viewer at Metro Fitness.
    const viewer = await failure(api.muteAiReminder(businessNamed('Metro Fitness'), 'images.hero'));
    expect(viewer.code).toBe('FORBIDDEN');
  });

  it('runs the AI test as a job and records its credit when it completes', async () => {
    MOCK_JOB_TIMING.queuedMs = 0;
    MOCK_JOB_TIMING.runningMs = 0;
    const dental = businessNamed('Sunrise Dental');
    const { jobId } = await api.startAiTest(dental);
    const job = await api.getJob(dental, jobId);
    expect(job).toMatchObject({ name: 'ai.test', state: 'completed', failureCode: null });
    expect(job.result?.text).toContain('Sunrise Dental');
    expect((await api.getAiUsage(dental)).creditsUsed).toBe(821);
    // Reading it again does not charge again.
    await api.getJob(dental, jobId);
    expect((await api.getAiUsage(dental)).creditsUsed).toBe(821);
  });

  it('reports a job as queued first, and 404 from another business', async () => {
    const dental = businessNamed('Sunrise Dental');
    const { jobId } = await api.startAiTest(dental);
    expect((await api.getJob(dental, jobId)).state).toBe('queued');
    const other = await failure(api.getJob(businessNamed('Green Leaf Café'), jobId));
    expect(other.code).toBe('NOT_FOUND');
  });

  it('lets only Owners and Admins start the AI test', async () => {
    const viewer = await failure(api.startAiTest(businessNamed('Metro Fitness')));
    expect(viewer.code).toBe('FORBIDDEN');
  });

  it('answers 503 ai_paused when AI is paused, and reports it in the usage', async () => {
    getMockAi(db).paused = true;
    const dental = businessNamed('Sunrise Dental');
    expect(isAiPaused(await failure(api.startAiTest(dental)))).toBe(true);
    expect((await api.getAiUsage(dental)).aiPaused).toBe(true);
  });

  it('answers 429 with the wait once a user starts too many AI requests', async () => {
    const dental = businessNamed('Sunrise Dental');
    for (let i = 0; i < 10; i += 1) await api.startAiTest(dental);
    const error = await failure(api.startAiTest(dental));
    expect(aiRateLimitRetryAfter(error)).toBeGreaterThan(0);
  });

  it('shapes 402 and 428 as the contract says', async () => {
    // No mocked route starts a heavy task yet, so check the shapes through the error helpers.
    const estimate = await api.estimateAi(businessNamed('Sunrise Dental'), {
      task: 'content.website',
    });
    const confirm = new ApiRequestError({
      status: 428,
      code: 'AI_CONFIRM_REQUIRED',
      message: 'Confirm',
      details: { reason: 'confirm_required', estimate },
      requestId: null,
    });
    expect(aiConfirmEstimate(confirm)).toEqual(estimate);
    const reached = new ApiRequestError({
      status: 402,
      code: 'AI_ALLOWANCE_REACHED',
      message: 'Used up',
      details: {
        reason: 'allowance_reached',
        task: 'content.website',
        creditsUsed: 1030,
        allowanceCredits: 1000,
        periodEnd: '2027-01-31T18:30:00.000Z',
      },
      requestId: null,
    });
    expect(aiAllowanceReached(reached)?.allowanceCredits).toBe(1000);
  });
});
