import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEndpoints } from '@/lib/api/endpoints';
import { ApiRequestError, validationIssues } from '@/lib/api/errors';
import { accountHandlers } from './accounts';
import { aiHandlers, MOCK_JOB_TIMING } from './ai';
import { brainHandlers } from './brain';
import { dashboardHandlers, monthPeriod } from './dashboard';
import { resetMockDb, type MockDb } from './db';
import { onboardingHandlers } from './onboarding';

const server = setupServer(
  ...accountHandlers,
  ...aiHandlers,
  ...brainHandlers,
  ...onboardingHandlers,
  ...dashboardHandlers,
);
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
  Object.assign(MOCK_JOB_TIMING, { queuedMs: 0, runningMs: 0 });
});
afterEach(() => {
  Object.assign(MOCK_JOB_TIMING, timing);
});

const api = createEndpoints(() => Promise.resolve('mock-token'));
let keyCount = 0;
const key = () => `key-${String((keyCount += 1))}`;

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

const answer = (
  businessId: string,
  questionId: string,
  value: string | string[],
  given: 'typed' | 'chip' | 'suggestion' | 'suggestion_edited' = 'typed',
) => api.answerOnboarding(businessId, { questionId, value, given }, key());

describe('mock onboarding API', () => {
  it('returns the state; members read it, other businesses are 404', async () => {
    const cafe = await api.getOnboarding(businessNamed('Green Leaf Café'));
    expect(cafe.status).toBe('in_progress');
    // No website, so the Instagram question is in the order (and skipped too).
    expect(cafe.questionOrder).toContain('instagram');
    expect(cafe.currentQuestionId).toBe('description');
    expect(cafe.skippedQuestionIds).toEqual(['website', 'instagram']);
    expect(cafe.progress).toEqual({ done: 5, total: 15 });

    const dental = await api.getOnboarding(businessNamed('Sunrise Dental'));
    expect(dental.status).toBe('finished');
    expect(dental.currentQuestionId).toBeNull();
    expect(dental.questionOrder).not.toContain('instagram');

    // A Viewer reads a fresh onboarding.
    const fitness = await api.getOnboarding(businessNamed('Metro Fitness'));
    expect(fitness.currentQuestionId).toBe('business_name');
    expect(fitness.progress.done).toBe(0);

    const other = await failure(api.getOnboarding(businessNamed('Lotus Yoga Studio')));
    expect(other.status).toBe(404);
  });

  it('saves answers into the Brain, asks one follow-up and moves on', async () => {
    const id = businessNamed('Green Leaf Café');
    const vague = await answer(id, 'description', 'Good food.');
    // Saved, but the same question stays current with the follow-up.
    expect(vague.currentQuestionId).toBe('description');
    expect(vague.followUp?.questionId).toBe('description');
    expect(vague.answers.find((a) => a.questionId === 'description')?.value).toBe('Good food.');

    const better = await answer(
      id,
      'description',
      'A vegetarian café in Indiranagar with fresh breakfasts and good coffee.',
      'suggestion_edited',
    );
    expect(better.followUp).toBeNull();
    expect(better.currentQuestionId).toBe('offerings');
    const brain = await api.getBrain(id);
    expect(brain.fields['profile.description']).toMatchObject({
      value: 'A vegetarian café in Indiranagar with fresh breakfasts and good coffee.',
      source: 'person',
    });

    // One follow-up per question: a second vague answer is just saved.
    const again = await answer(id, 'description', 'Coffee.');
    expect(again.followUp).toBeNull();
  });

  it('skips optional questions, refuses to skip required ones and goes back', async () => {
    const id = businessNamed('Green Leaf Café');
    const required = await failure(api.skipOnboardingQuestion(id, 'description', key()));
    expect(required.status).toBe(409);
    expect(required.details).toMatchObject({ reason: 'question_required' });

    await answer(id, 'description', 'A vegetarian café with fresh breakfasts and good coffee.');
    const skipped = await api.skipOnboardingQuestion(id, 'offerings', key());
    expect(skipped.skippedQuestionIds).toContain('offerings');
    expect(skipped.currentQuestionId).toBe('differentiator');

    const back = await api.backToOnboardingQuestion(id, 'description', key());
    expect(back.currentQuestionId).toBe('description');
    // Answering it again continues at the first question neither answered nor skipped.
    const next = await answer(id, 'description', 'A vegetarian café with fresh breakfasts daily.');
    expect(next.currentQuestionId).toBe('differentiator');

    const missing = await failure(api.backToOnboardingQuestion(id, 'nonsense', key()));
    expect(missing.status).toBe(400);
  });

  it('checks the value against the question', async () => {
    const id = businessNamed('Green Leaf Café');
    const chip = await failure(answer(id, 'main_goal', 'world_domination', 'chip'));
    expect(chip.status).toBe(400);
    expect(validationIssues(chip)[0]).toMatchObject({ path: 'value', code: 'invalid_option' });

    const tooMany = await failure(
      answer(id, 'tone', ['friendly', 'professional', 'playful', 'premium'], 'chip'),
    );
    expect(validationIssues(tooMany)[0]?.code).toBe('too_big');

    const phone = await answer(id, 'phone', '098400 22222');
    expect(phone.answers.find((a) => a.questionId === 'phone')?.value).toBe('+919840022222');
    const badPhone = await failure(answer(id, 'phone', '12345'));
    expect(validationIssues(badPhone)[0]?.code).toBe('invalid_phone');

    // The website was skipped, so Instagram is asked; a link without https:// gets it.
    const instagram = await answer(id, 'instagram', 'instagram.com/greenleaf');
    expect(instagram.answers.find((a) => a.questionId === 'instagram')?.value).toBe(
      'https://instagram.com/greenleaf',
    );
    const badUrl = await failure(answer(id, 'instagram', 'not a link'));
    expect(validationIssues(badUrl)[0]?.code).toBe('invalid_url');
  });

  it('scans the website, shows the card and confirms it once', async () => {
    const id = businessNamed('Green Leaf Café');
    const started = await answer(id, 'website', 'greenleaf.example.in');
    // With a website, the Instagram question leaves the order.
    expect(started.questionOrder).not.toContain('instagram');
    expect(started.scan).toMatchObject({ state: 'queued', url: 'https://greenleaf.example.in/' });

    const result = await api.getWebsiteScan(id);
    expect(result.scan?.state).toBe('completed');
    expect(result.scan?.foundCount).toBeGreaterThan(0);
    const items = result.found?.groups.flatMap((group) => group.items) ?? [];
    expect(items.every((item) => item.source.type === 'website')).toBe(true);

    const ticked = items.filter((item) => item.selected).map((item) => ({ id: item.id }));
    const saved = await api.confirmWebsiteScan(id, { items: ticked }, key());
    expect(saved.savedFields + saved.savedItems).toBe(ticked.length);
    expect(saved.brain.fields['contact.email'].value).toBe('hello@greenleaf.example.in');

    const twice = await failure(api.confirmWebsiteScan(id, { items: ticked }, key()));
    expect(twice.details).toMatchObject({ reason: 'already_confirmed' });
    const retry = await failure(api.retryWebsiteScan(id, key()));
    expect(retry.details).toMatchObject({ reason: 'scan_retry_not_allowed' });
  });

  it('reports a failed scan and allows three scans in all', async () => {
    const id = businessNamed('Green Leaf Café');
    const none = await failure(api.confirmWebsiteScan(id, { items: [] }, key()));
    expect(none.details).toMatchObject({ reason: 'scan_not_ready' });

    await answer(id, 'website', 'unreachable.example.in');
    let result = await api.getWebsiteScan(id);
    expect(result.scan).toMatchObject({
      state: 'failed',
      failureReason: 'unreachable',
      canRetry: true,
    });
    expect(result.found).toBeNull();

    await api.retryWebsiteScan(id, key());
    result = await api.getWebsiteScan(id);
    expect(result.scan?.canRetry).toBe(true);
    await api.retryWebsiteScan(id, key());
    result = await api.getWebsiteScan(id);
    expect(result.scan).toMatchObject({ state: 'failed', canRetry: false });
    const fourth = await failure(api.retryWebsiteScan(id, key()));
    expect(fourth.details).toMatchObject({ reason: 'scan_retry_not_allowed' });
  });

  it('suggests answers for describing questions only', async () => {
    const id = businessNamed('Green Leaf Café');
    const suggestions = await api.getOnboardingSuggestions(id, 'description');
    expect(suggestions.from).toBe('ai');
    expect(suggestions.items.length).toBeGreaterThanOrEqual(3);
    expect(suggestions.items[0]).toMatch(/Green Leaf Café/);

    const plain = await failure(api.getOnboardingSuggestions(id, 'city'));
    expect(plain.status).toBe(400);
    const viewer = await failure(
      api.getOnboardingSuggestions(businessNamed('Metro Fitness'), 'description'),
    );
    expect(viewer.status).toBe(403);
  });

  it('finishes only with the required answers, then refuses changes', async () => {
    const id = businessNamed('Green Leaf Café');
    const early = await failure(api.finishOnboarding(id, key()));
    expect(early.status).toBe(409);
    expect(early.details).toMatchObject({
      reason: 'required_missing',
      questionIds: ['description', 'main_goal'],
    });

    await answer(id, 'description', 'A vegetarian café with fresh breakfasts and good coffee.');
    await answer(id, 'main_goal', 'more_leads', 'chip');
    const done = await api.finishOnboarding(id, key());
    expect(done.status).toBe('finished');
    expect(done.currentQuestionId).toBeNull();
    expect((await api.finishOnboarding(id, key())).finishedAt).toBe(done.finishedAt);

    const late = await failure(answer(id, 'city', 'Mysuru'));
    expect(late.details).toMatchObject({ reason: 'onboarding_finished' });
  });

  it('refuses every change from a Viewer', async () => {
    const id = businessNamed('Metro Fitness');
    for (const request of [
      () => answer(id, 'business_name', 'Metro Fitness'),
      () => api.skipOnboardingQuestion(id, 'website', key()),
      () => api.backToOnboardingQuestion(id, 'business_name', key()),
      () => api.finishOnboarding(id, key()),
      () => api.retryWebsiteScan(id, key()),
    ]) {
      expect((await failure(request())).status).toBe(403);
    }
  });
});

describe('mock dashboard summary', () => {
  it('returns zeros in the business currency and the next steps in order', async () => {
    const summary = await api.getDashboardSummary(businessNamed('Green Leaf Café'));
    expect(summary).toMatchObject({
      onboardingStatus: 'in_progress',
      hasActivity: false,
      timezone: 'Asia/Kolkata',
      metrics: { contacts: 0, revenueThisMonth: { amountMinor: 0, currency: 'INR' } },
    });
    expect(summary.nextSteps[0]).toMatchObject({ kind: 'finish_onboarding', done: false });
    const website = summary.nextSteps.find((step) => step.id === 'answer_question:website');
    expect(website).toMatchObject({ target: 'brain', questionId: 'website', done: false });
    expect(summary.nextSteps.find((s) => s.kind === 'connect_facebook')?.permission).toBe(
      'business.owner',
    );

    const dental = await api.getDashboardSummary(businessNamed('Sunrise Dental'));
    expect(dental.onboardingStatus).toBe('finished');
    expect(dental.nextSteps.find((s) => s.kind === 'review_brain_drafts')?.label).toMatch(/4/);

    const other = await failure(api.getDashboardSummary(businessNamed('Lotus Yoga Studio')));
    expect(other.status).toBe(404);
  });

  it('uses the calendar month in the business timezone', () => {
    // 18 Dec 2026, 20:00 in India is still December there.
    const period = monthPeriod(Date.parse('2026-12-18T14:30:00Z'), 'Asia/Kolkata');
    expect(period).toEqual({
      start: '2026-11-30T18:30:00.000Z',
      end: '2026-12-31T18:30:00.000Z',
    });
    // 31 Dec 2026, 20:00 UTC is already January in India.
    expect(monthPeriod(Date.parse('2026-12-31T20:00:00Z'), 'Asia/Kolkata').start).toBe(
      '2026-12-31T18:30:00.000Z',
    );
  });
});
