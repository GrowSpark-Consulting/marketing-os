/**
 * Day 10 end-to-end (Week 2 plan "Day 10": done when these pass): a brand-new user goes from
 * sign-up to the empty dashboard through the API only, following `currentQuestionId` the way the
 * web app does:
 *
 * 1. with a website: the scan starts, its card is confirmed, onboarding finishes;
 * 2. without a website: the Instagram question replaces it, skipped questions become next steps;
 * 3. with AI unavailable (paused): suggestions come from the starter pack, the follow-up uses the
 *    question's own wording, and onboarding still finishes.
 *
 * The worker's part of the scan (reading the site, the AI drafting) is played by writing what the
 * Day 9 jobs write; those jobs have their own pipeline test in apps/worker.
 */
import {
  ONBOARDING_QUESTIONS,
  ONBOARDING_STARTER_PACK,
  type DashboardSummary,
  type OnboardingState,
  type OnboardingSuggestions,
  type WebsiteScanResult,
} from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness, type TestUser } from '../test/accounts-harness.js';

/** A typed answer or chips; `'skip'` skips; `'suggestion'` taps the first suggestion. */
type Answers = Record<string, string | string[]>;

const harnesses: Harness[] = [];
afterAll(async () => {
  for (const h of harnesses) await h.close();
});

function client(h: Harness, user: TestUser, businessId: string) {
  const base = `/api/v1/businesses/${businessId}`;
  const auth = { Authorization: `Bearer ${user.token}` };
  return {
    async get<T>(path: string): Promise<T> {
      const res = await request(h.app).get(`${base}${path}`).set(auth);
      expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(200);
      return res.body as T;
    },
    async post<T>(path: string, body: object = {}, status = 200): Promise<T> {
      const res = await request(h.app).post(`${base}${path}`).set(auth).send(body);
      expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(status);
      return res.body as T;
    },
  };
}

/**
 * Answers the chat as a person would: the current question each time, until the summary card.
 * `suggestion` taps the first suggestion; `skip` skips; a follow-up is answered with more words.
 */
async function walkChat(
  api: ReturnType<typeof client>,
  answers: Answers,
  onScanStarted?: () => Promise<void>,
): Promise<{ state: OnboardingState; suggestions: OnboardingSuggestions[] }> {
  let state = await api.get<OnboardingState>('/onboarding');
  const suggestions: OnboardingSuggestions[] = [];
  for (let step = 0; state.currentQuestionId !== null; step += 1) {
    expect(step).toBeLessThan(40);
    const questionId = state.currentQuestionId;
    if (state.followUp?.questionId === questionId) {
      state = await api.post('/onboarding/answers', {
        questionId,
        value: 'Families and working people nearby who want friendly, reliable service',
        given: 'typed',
      });
      continue;
    }
    const planned = answers[questionId];
    if (planned === undefined || planned === 'skip') {
      state = await api.post('/onboarding/skip', { questionId });
      continue;
    }
    if (planned === 'suggestion') {
      const offered = await api.get<OnboardingSuggestions>(`/onboarding/suggestions/${questionId}`);
      suggestions.push(offered);
      state = await api.post('/onboarding/answers', {
        questionId,
        value: offered.items[0],
        given: 'suggestion',
      });
      continue;
    }
    state = await api.post('/onboarding/answers', {
      questionId,
      value: planned,
      given: Array.isArray(planned) ? 'chip' : 'typed',
    });
    if (questionId === 'website') await onScanStarted?.();
  }
  return { state, suggestions };
}

async function signUp(h: Harness, label: string, name: string) {
  const user = h.user(label);
  const business = await h.createBusiness(user, name);
  return { user, businessId: business.id, api: client(h, user, business.id) };
}

describe('Day 10 end to end: sign-up to the empty dashboard', () => {
  it('1. with a website: the scan card is confirmed and onboarding finishes', async () => {
    const h = createHarness();
    harnesses.push(h);
    const { businessId, api } = await signUp(h, 'e2e-web', 'Smile Dental');
    const db = h.database.forBusiness(businessId);

    const { state } = await walkChat(
      api,
      {
        business_name: 'Smile Dental',
        website: 'smile-dental.example',
        industry: 'clinic_health',
        city: 'Chennai',
        description: 'suggestion',
        offerings: 'Check-ups, cleaning, fillings, braces and root canal treatment for all ages',
        differentiator: 'skip',
        customers: 'suggestion',
        reach: 'local',
        main_goal: 'more_calls',
        tone: ['friendly', 'professional'],
        languages: ['en', 'ta'],
        ad_budget: 'skip',
        phone: '98400 11111',
      },
      async () => {
        // The worker reads the site and drafts the card while the chat goes on.
        const scan = await db.brainWebsiteScan.findFirstOrThrow({ orderBy: { id: 'desc' } });
        await db.brainFoundItem.create({
          data: {
            businessId,
            scanId: scan.id,
            groupId: 'contact',
            targetType: 'field',
            targetKey: 'contact.email',
            label: 'Email',
            value: 'hello@smile-dental.example',
            confidence: 'high',
            sourceUrl: 'https://smile-dental.example/contact',
            position: 0,
          },
        });
        await db.brainWebsiteScan.update({
          where: { id: scan.id },
          data: { state: 'completed', finishedAt: new Date(), jobId: null },
        });
      },
    );
    expect(state.questionOrder).not.toContain('instagram');
    expect(state.progress.done).toBe(state.progress.total);
    expect(state.scan).toMatchObject({ state: 'completed', foundCount: 1 });

    // The confirm card, then the summary card's finish.
    const card = await api.get<WebsiteScanResult>('/onboarding/scan');
    const selected = (card.found?.groups ?? []).flatMap((g) => g.items).filter((i) => i.selected);
    expect(selected.map((item) => item.label)).toEqual(['Email']);
    await api.post('/onboarding/scan/confirm', { items: selected.map(({ id }) => ({ id })) });
    const finished = await api.post<OnboardingState>('/onboarding/finish');
    expect(finished.status).toBe('finished');

    const dashboard = await api.get<DashboardSummary>('/dashboard/summary');
    expect(dashboard).toMatchObject({ onboardingStatus: 'finished', hasActivity: false });
    expect(dashboard.nextSteps.map((s) => [s.id, s.done])).toEqual([
      ['finish_onboarding', true],
      ['answer_question:differentiator', false],
      ['answer_question:ad_budget', false],
      ['confirm_scan', true],
      ['connect_facebook', false],
      ['import_contacts', false],
      ['create_first_campaign', false],
    ]);
  });

  it('2. without a website: Instagram instead, skipped questions become next steps', async () => {
    const h = createHarness();
    harnesses.push(h);
    const { api } = await signUp(h, 'e2e-noweb', 'Chai Corner');

    const { state } = await walkChat(api, {
      business_name: 'Chai Corner',
      website: 'skip',
      instagram: '@chai.corner',
      industry: 'restaurant_food',
      description: 'A small tea and snacks corner near the bus stand, open from early morning',
      main_goal: 'more_walk_ins',
    });
    expect(state.questionOrder).toContain('instagram');
    expect(state.progress).toEqual({
      done: ONBOARDING_QUESTIONS.length,
      total: ONBOARDING_QUESTIONS.length,
    });
    expect(state.scan).toBeNull();
    expect(state.answers.find((a) => a.questionId === 'instagram')?.value).toBe(
      'https://www.instagram.com/chai.corner',
    );

    await api.post('/onboarding/finish');
    const dashboard = await api.get<DashboardSummary>('/dashboard/summary');
    const skipped = dashboard.nextSteps.filter((s) => s.kind === 'answer_question');
    expect(skipped.map((s) => s.questionId)).toEqual([
      'website',
      'city',
      'offerings',
      'differentiator',
      'customers',
      'reach',
      'tone',
      'languages',
      'ad_budget',
      'phone',
    ]);
    expect(dashboard.nextSteps.some((s) => s.kind === 'confirm_scan')).toBe(false);
  });

  it('3. with AI unavailable: starter-pack suggestions, fallback follow-up, onboarding finishes', async () => {
    const h = createHarness({ aiPaused: true });
    harnesses.push(h);
    const { api } = await signUp(h, 'e2e-noai', 'Glow Salon');

    const { state, suggestions } = await walkChat(api, {
      business_name: 'Glow Salon',
      website: 'skip',
      instagram: 'skip',
      industry: 'beauty_wellness',
      description: 'Hair and skin',
      offerings: 'suggestion',
      differentiator: 'suggestion',
      customers: 'suggestion',
      main_goal: 'more_calls',
    });
    expect(suggestions.map((s) => s.from)).toEqual([
      'starter_pack',
      'starter_pack',
      'starter_pack',
    ]);
    expect(suggestions[0]?.items).toEqual([...ONBOARDING_STARTER_PACK.beauty_wellness.offerings]);
    // The short description got the question's own follow-up, then the longer answer replaced it.
    expect(state.answers.find((a) => a.questionId === 'description')?.value).toBe(
      'Families and working people nearby who want friendly, reliable service',
    );

    const finished = await api.post<OnboardingState>('/onboarding/finish');
    expect(finished.status).toBe('finished');
    const dashboard = await api.get<DashboardSummary>('/dashboard/summary');
    expect(dashboard.onboardingStatus).toBe('finished');
  });
});
