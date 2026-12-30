/**
 * Chat onboarding and the empty dashboard (Week 2 plan day 10; contracts shared/onboarding.ts,
 * shared/dashboard.ts; D18), against the real app and PostgreSQL with the fake AI provider.
 *
 * Every route: success, invalid input, wrong role (Viewer) and another business (404). The
 * route-wide isolation suite (business-routes.isolation.test.ts) also covers every route here.
 * The worker's part of the website scan is played by writing the scan's rows as the Day 9 jobs do
 * (their own tests: apps/worker scan-pipeline.integration.test.ts).
 */
import {
  ONBOARDING_BUDGET_REASON,
  ONBOARDING_BUDGET_STARTER,
  ONBOARDING_QUESTIONS,
  ONBOARDING_STARTER_PACK,
  type ActivityList,
  type Brain,
  type ConfirmFoundItemsResult,
  type DashboardSummary,
  type OnboardingState,
  type OnboardingSuggestedChoice,
  type OnboardingSuggestions,
  type OnboardingWriteResult,
  type WebsiteScan,
  type WebsiteScanResult,
} from '@marketing-os/contracts';
import { getContext, runWithContext } from '@marketing-os/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('onb-owner');
const editor = h.user('onb-editor');
const viewer = h.user('onb-viewer');
const otherOwner = h.user('onb-other');
let businessId: string;
let otherBusinessId: string;

const as = (user: TestUser) => ({ Authorization: `Bearer ${user.token}` });
const base = (id = businessId) => `/api/v1/businesses/${id}/onboarding`;

function get(path: string, user: TestUser = owner) {
  return request(h.app).get(path).set(as(user));
}
function post(path: string, user: TestUser = owner, body: object = {}) {
  return request(h.app).post(path).set(as(user)).send(body);
}

async function state(id = businessId, user: TestUser = owner): Promise<OnboardingState> {
  const res = await get(base(id), user);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as OnboardingState;
}

async function answer(
  id: string,
  questionId: string,
  value: string | string[],
  user: TestUser = owner,
): Promise<OnboardingState> {
  const res = await post(`${base(id)}/answers`, user, {
    questionId,
    value,
    given: Array.isArray(value) ? 'chip' : 'typed',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as OnboardingState;
}

async function skip(id: string, questionId: string): Promise<OnboardingState> {
  const res = await post(`${base(id)}/skip`, owner, { questionId });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as OnboardingState;
}

async function brain(id = businessId): Promise<Brain> {
  return (await get(`/api/v1/businesses/${id}/brain`)).body as Brain;
}

function inBusiness<T>(id: string, fn: () => Promise<T>): Promise<T> {
  return runWithContext(
    { requestId: 'onboarding-test', actorType: 'system', database: h.database, businessId: id },
    fn,
  );
}

/** What the Day 9 jobs write when a scan ends. */
async function finishScan(
  id: string,
  scanId: string,
  outcome: 'completed' | 'failed',
): Promise<void> {
  const db = h.database.forBusiness(id);
  if (outcome === 'failed') {
    await db.brainWebsiteScan.update({
      where: { id: scanId },
      data: { state: 'failed', failureReason: 'unreachable', finishedAt: new Date(), jobId: null },
    });
    return;
  }
  await db.brainSourceText.create({
    data: {
      businessId: id,
      scanId,
      url: 'https://smile-dental.example/',
      title: 'Smile Dental',
      content: 'Smile Dental is a family dental clinic. Call us. Email hello@smile-dental.example.',
      contentHash: '0'.repeat(64),
      position: 0,
    },
  });
  await db.brainFoundItem.createMany({
    data: [
      {
        businessId: id,
        scanId,
        groupId: 'contact',
        targetType: 'field',
        targetKey: 'contact.email',
        label: 'Email',
        value: 'hello@smile-dental.example',
        confidence: 'high',
        sourceUrl: 'https://smile-dental.example/',
        position: 0,
      },
      {
        businessId: id,
        scanId,
        groupId: 'offerings',
        targetType: 'item',
        targetKey: 'service',
        label: 'Service',
        value: { name: 'Teeth cleaning', description: null, price: null, priceNote: null },
        confidence: 'low',
        sourceUrl: 'https://smile-dental.example/services',
        position: 1,
      },
    ],
  });
  await db.brainWebsiteScan.update({
    where: { id: scanId },
    data: { state: 'completed', finishedAt: new Date(), jobId: null },
  });
}

async function newBusiness(name: string): Promise<string> {
  return (await h.createBusiness(owner, name)).id;
}

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Smile Dental')).id;
  otherBusinessId = (await h.createBusiness(otherOwner, 'Other Dental')).id;
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
});

afterAll(async () => {
  await h.close();
});

describe('GET …/onboarding', () => {
  it('a new business starts at the business name, every member can read it', async () => {
    const id = await newBusiness('Fresh');
    const fresh = await state(id);
    expect(fresh).toMatchObject({
      status: 'in_progress',
      currentQuestionId: 'business_name',
      answers: [],
      skippedQuestionIds: [],
      followUp: null,
      scan: null,
      finishedAt: null,
    });
    expect(fresh.questionOrder).not.toContain('instagram');
    expect(fresh.progress).toEqual({ done: 0, total: ONBOARDING_QUESTIONS.length - 1 });
    expect((await state(businessId, viewer)).status).toBe('in_progress');
  });

  it("another business's onboarding is 404 with no data", async () => {
    const res = await get(base(otherBusinessId));
    expectError(res, 404, 'NOT_FOUND');
    expect(Object.keys(res.body as object)).toEqual(['error']);
  });
});

describe('POST …/onboarding/answers', () => {
  it('saves the answer into the Brain as accepted, logs it and moves on', async () => {
    const next = await answer(businessId, 'business_name', '  Smile Dental  ', editor);
    expect(next.currentQuestionId).toBe('website');
    expect(next.answers).toEqual([
      expect.objectContaining({
        questionId: 'business_name',
        value: 'Smile Dental',
        given: 'typed',
        answeredBy: { type: 'user', userId: expect.any(String) as string, name: editor.name },
      }),
    ]);
    expect(next.progress.done).toBe(1);
    expect((await brain()).fields['profile.businessName']).toMatchObject({
      value: 'Smile Dental',
      source: 'person',
    });
    const activity = (await get(`/api/v1/businesses/${businessId}/activity?limit=100`))
      .body as ActivityList;
    expect(activity.data.map((entry) => entry.action)).toContain('onboarding.answered');
  });

  it('checks the value against the question (400 on value)', async () => {
    const bad = async (questionId: string, value: string | string[], code: string) => {
      const res = await post(`${base()}/answers`, owner, { questionId, value, given: 'typed' });
      expectError(res, 400, 'VALIDATION_ERROR');
      expect(
        (res.body as { error: { details: { issues: unknown[] } } }).error.details.issues,
      ).toEqual([expect.objectContaining({ path: 'value', code })]);
    };
    await bad('industry', 'space_travel', 'invalid_option');
    await bad('industry', ['clinic_health'], 'invalid_type');
    await bad('tone', 'friendly', 'invalid_type');
    await bad('tone', ['friendly', 'friendly'], 'invalid_option');
    await bad('tone', ['friendly', 'professional', 'playful', 'premium'], 'too_many_choices');
    await bad('website', 'not a web address', 'invalid_url');
    await bad('website', 'http://localhost', 'invalid_url');
    await bad('phone', '12', 'invalid_phone');
    await bad('city', 'x'.repeat(101), 'too_long');
    expectError(
      await post(`${base()}/answers`, owner, { questionId: 'nope', value: 'x', given: 'typed' }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await post(`${base()}/answers`, owner, { questionId: 'city' }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('normalises the phone to E.164 in the business country', async () => {
    const id = await newBusiness('Phone');
    const next = await answer(id, 'phone', '98400 11111');
    expect(next.answers.find((a) => a.questionId === 'phone')?.value).toBe('+919840011111');
    // Phone is the last question; the earlier ones are still open, so the chat goes back to them.
    expect(next.currentQuestionId).toBe('business_name');
  });

  it('a Viewer cannot answer (403); another business is 404', async () => {
    const body = { questionId: 'city', value: 'Chennai', given: 'typed' };
    expectError(await post(`${base()}/answers`, viewer, body), 403, 'FORBIDDEN');
    expectError(await post(`${base(otherBusinessId)}/answers`, owner, body), 404, 'NOT_FOUND');
    expect((await state(otherBusinessId, otherOwner)).answers).toEqual([]);
  });
});

describe('follow-up for a short describing answer', () => {
  it('asks once (AI wording), keeps the question current, and the second answer replaces the first', async () => {
    const id = await newBusiness('Follow');
    h.aiProvider.answerJson({ question: 'Who do you mostly help, and where?' });
    const first = await answer(id, 'description', 'We fix teeth');
    expect(first.followUp).toEqual({
      questionId: 'description',
      text: 'Who do you mostly help, and where?',
    });
    expect(first.currentQuestionId).toBe('description');

    const second = await answer(id, 'description', 'Family dentist');
    expect(second.followUp).toBeNull();
    expect(second.currentQuestionId).toBe('business_name');
    expect(second.answers.find((a) => a.questionId === 'description')?.value).toBe(
      'Family dentist',
    );
  });

  it("uses the question's own wording when the AI cannot run, and skip keeps the first answer", async () => {
    const id = await newBusiness('Follow fallback');
    h.aiProvider.failWith('unavailable', undefined, 1);
    const first = await answer(id, 'offerings', 'Cleaning');
    expect(first.followUp?.text).toBe(
      ONBOARDING_QUESTIONS.find((q) => q.id === 'offerings')?.followUpPrompt,
    );
    const skipped = await skip(id, 'offerings');
    expect(skipped.followUp).toBeNull();
    expect(skipped.skippedQuestionIds).not.toContain('offerings');
    expect(skipped.answers.find((a) => a.questionId === 'offerings')?.value).toBe('Cleaning');
  });

  it('a long enough answer gets no follow-up', async () => {
    const id = await newBusiness('No follow');
    const next = await answer(
      id,
      'customers',
      'Families and office workers living in south Chennai who want gentle dental care',
    );
    expect(next.followUp).toBeNull();
  });

  const VAGUE = 'We offer the best quality service to all our customers';
  it('a long answer that says nothing gets one too, once', async () => {
    const id = await newBusiness('Vague');
    h.aiProvider.answerJson({ vague: true, question: 'Which treatment do people come for most?' });
    const first = await answer(id, 'offerings', VAGUE);
    expect(first).toMatchObject({
      currentQuestionId: 'offerings',
      followUp: { questionId: 'offerings', text: 'Which treatment do people come for most?' },
    });
    const calls = h.aiProvider.calls.length;
    const second = await answer(id, 'offerings', VAGUE);
    expect(second.followUp).toBeNull();
    expect(h.aiProvider.calls).toHaveLength(calls);
  });

  it('without AI only the number of words counts; our own suggestion is not questioned', async () => {
    const id = await newBusiness('Vague, no AI');
    h.aiProvider.failWith('unavailable', undefined, 1);
    expect((await answer(id, 'offerings', VAGUE)).followUp).toBeNull();
    const calls = h.aiProvider.calls.length;
    const res = await post(`${base(id)}/answers`, owner, {
      questionId: 'customers',
      value: VAGUE,
      given: 'suggestion',
    });
    expect(res.body).toMatchObject({ followUp: null });
    expect(h.aiProvider.calls).toHaveLength(calls);
  });
});

describe('POST …/onboarding/skip and …/back', () => {
  it('a required question cannot be skipped (409 question_required)', async () => {
    expectError(
      await post(`${base()}/skip`, owner, { questionId: 'industry' }),
      409,
      'CONFLICT',
      'question_required',
    );
  });

  it('skipping the website adds the Instagram question, which takes a handle', async () => {
    const id = await newBusiness('No website');
    await answer(id, 'business_name', 'Chai Corner');
    const skipped = await skip(id, 'website');
    expect(skipped.questionOrder).toContain('instagram');
    expect(skipped.currentQuestionId).toBe('instagram');
    expect(skipped.progress).toEqual({ done: 2, total: ONBOARDING_QUESTIONS.length });
    const next = await answer(id, 'instagram', '@chai.corner');
    expect(next.answers.find((a) => a.questionId === 'instagram')?.value).toBe(
      'https://www.instagram.com/chai.corner',
    );
    expect(next.currentQuestionId).toBe('industry');
    expect(next.scan).toBeNull();
  });

  it('back makes an earlier question current; answering it goes to the first open question', async () => {
    const id = await newBusiness('Back');
    await answer(id, 'business_name', 'First name');
    await skip(id, 'website');
    const back = await post(`${base(id)}/back`, owner, { questionId: 'business_name' });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect((back.body as OnboardingState).currentQuestionId).toBe('business_name');
    const next = await answer(id, 'business_name', 'Second name');
    expect(next.currentQuestionId).toBe('instagram');
    expect(next.answers.find((a) => a.questionId === 'business_name')?.value).toBe('Second name');
  });

  it('a question outside the order is 409; invalid input 400; Viewer 403; another business 404', async () => {
    expectError(
      await post(`${base()}/back`, owner, { questionId: 'instagram' }),
      409,
      'CONFLICT',
      'question_not_available',
    );
    expectError(
      await post(`${base()}/skip`, owner, { questionId: 'nope' }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(await post(`${base()}/back`, owner, {}), 400, 'VALIDATION_ERROR');
    expectError(await post(`${base()}/skip`, viewer, { questionId: 'city' }), 403, 'FORBIDDEN');
    expectError(await post(`${base()}/back`, viewer, { questionId: 'city' }), 403, 'FORBIDDEN');
    expectError(
      await post(`${base(otherBusinessId)}/skip`, owner, { questionId: 'city' }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('GET …/onboarding/suggestions/{questionId}', () => {
  it('answers with the AI suggestions when they fit', async () => {
    h.aiProvider.answerJson({
      suggestions: [
        'A family dental clinic in Chennai.',
        'Gentle dental care for all ages.',
        'A dental clinic with modern equipment.',
        'Friendly dentists close to home.',
        'A fifth one that is dropped.',
      ],
    });
    const res = await get(`${base()}/suggestions/description`, editor);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body as OnboardingSuggestions).toEqual({
      questionId: 'description',
      from: 'ai',
      items: [
        'A family dental clinic in Chennai.',
        'Gentle dental care for all ages.',
        'A dental clinic with modern equipment.',
        'Friendly dentists close to home.',
      ],
    });
  });

  it("falls back to the industry's starter pack when the AI answers do not fit or the AI is down", async () => {
    await answer(businessId, 'industry', 'clinic_health');
    h.aiProvider.answerJson({ suggestions: ['only one'] }, { raw: 'not json' });
    const invalid = (await get(`${base()}/suggestions/offerings`)).body as OnboardingSuggestions;
    expect(invalid).toEqual({
      questionId: 'offerings',
      from: 'starter_pack',
      items: [...ONBOARDING_STARTER_PACK.clinic_health.offerings],
    });

    h.aiProvider.failWith('unavailable', undefined, 1);
    const down = (await get(`${base()}/suggestions/customers`)).body as OnboardingSuggestions;
    expect(down.from).toBe('starter_pack');
    expect(down.items).toEqual([...ONBOARDING_STARTER_PACK.clinic_health.customers]);
  });

  it('a question without suggestions is 400, an unknown one 404, Viewer 403, another business 404', async () => {
    const city = await get(`${base()}/suggestions/city`);
    expectError(city, 400, 'VALIDATION_ERROR');
    expectError(await get(`${base()}/suggestions/nope`), 404, 'NOT_FOUND');
    expectError(await get(`${base()}/suggestions/description`, viewer), 403, 'FORBIDDEN');
    expectError(await get(`${base(otherBusinessId)}/suggestions/description`), 404, 'NOT_FOUND');
  });
});

describe('GET …/onboarding/suggested-choice/{questionId} (D42)', () => {
  const choice = async (id: string, questionId: string) => {
    const res = await get(`${base(id)}/suggested-choice/${questionId}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body as OnboardingSuggestedChoice).suggestion;
  };

  it('suggests one choice with its reason and saves nothing', async () => {
    const id = await newBusiness('Choice');
    await answer(id, 'business_name', 'Smile Dental Clinic');
    const before = await state(id);
    h.aiProvider.answerJson({ choices: ['clinic_health'], reason: 'Your name says clinic.' });
    expect(await choice(id, 'industry')).toEqual({
      value: 'clinic_health',
      reason: 'Your name says clinic.',
      from: 'ai',
    });
    // A question with several chips gets a list, as its answer takes it.
    h.aiProvider.answerJson({ choices: ['friendly', 'simple'], reason: 'You help families.' });
    expect(await choice(id, 'tone')).toMatchObject({ value: ['friendly', 'simple'] });
    expect(await state(id)).toEqual(before);
    expect((await brain(id)).fields['profile.industry'].value).toBeNull();
  });

  it('has no suggestion (not an error) when the AI is down, or nothing is known yet', async () => {
    const id = await newBusiness('Choice down');
    const calls = h.aiProvider.calls.length;
    expect(await choice(id, 'industry')).toBeNull();
    expect(h.aiProvider.calls.length).toBe(calls);
    await answer(id, 'business_name', 'Smile');
    h.aiProvider.failWith('unavailable', undefined, 1);
    expect(await choice(id, 'main_goal')).toBeNull();
  });

  it('takes the ad budget from the industry starter pack, never from the AI', async () => {
    const id = await newBusiness('Choice budget');
    const calls = h.aiProvider.calls.length;
    expect(await choice(id, 'ad_budget')).toBeNull();
    await answer(id, 'industry', 'clinic_health');
    expect(await choice(id, 'ad_budget')).toEqual({
      value: ONBOARDING_BUDGET_STARTER.clinic_health,
      reason: ONBOARDING_BUDGET_REASON,
      from: 'starter_pack',
    });
    expect(h.aiProvider.calls.length).toBe(calls);
  });

  it('another kind of question is 400, an unknown one 404, Viewer 403, another business 404', async () => {
    const path = (question: string, id = businessId) => `${base(id)}/suggested-choice/${question}`;
    expectError(await get(path('city')), 400, 'VALIDATION_ERROR');
    expectError(await get(path('description')), 400, 'VALIDATION_ERROR');
    expectError(await get(path('nope')), 404, 'NOT_FOUND');
    expectError(await get(path('industry'), viewer), 403, 'FORBIDDEN');
    expectError(await get(path('industry', otherBusinessId)), 404, 'NOT_FOUND');
  });
});

describe('POST …/onboarding/answers/{questionId}/write (D42)', () => {
  const path = (question: string, id = businessId) => `${base(id)}/answers/${question}/write`;

  it('returns the improved text; nothing is saved until the user sends it as their answer', async () => {
    const id = await newBusiness('Write');
    const before = await state(id);
    const better = 'We are a friendly family dental clinic offering gentle care for all ages.';
    h.aiProvider.answerJson({ text: better });
    const res = await post(path('description', id), owner, {
      draft: 'we do teeth for familys',
      instruction: 'more formal',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body as OnboardingWriteResult).toEqual({
      questionId: 'description',
      text: better,
      suggestions: [],
    });
    expect(await state(id)).toEqual(before);
    expect((await brain(id)).fields['profile.description'].value).toBeNull();

    const taken = await post(`${base(id)}/answers`, owner, {
      questionId: 'description',
      value: better,
      given: 'suggestion',
    });
    expect((taken.body as OnboardingState).answers).toEqual([
      expect.objectContaining({ value: better, given: 'suggestion' }),
    ]);
    expect((await brain(id)).fields['profile.description']).toMatchObject({
      value: better,
      source: 'person',
    });
  });

  it('AI down: no text and the starter pack, never an error', async () => {
    const id = await newBusiness('Write down');
    await answer(id, 'industry', 'clinic_health');
    h.aiProvider.failWith('unavailable', undefined, 1);
    const res = await post(path('offerings', id), owner, { draft: 'cleaning' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body as OnboardingWriteResult).toEqual({
      questionId: 'offerings',
      text: null,
      suggestions: [...ONBOARDING_STARTER_PACK.clinic_health.offerings],
    });
  });

  it('invalid input 400, unknown question 404, Viewer 403, another business 404', async () => {
    const draft = { draft: 'We fix teeth' };
    expectError(await post(path('description'), owner, {}), 400, 'VALIDATION_ERROR');
    expectError(await post(path('description'), owner, { draft: '  ' }), 400, 'VALIDATION_ERROR');
    expectError(
      await post(path('customers'), owner, { draft: 'x'.repeat(1001) }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(await post(path('city'), owner, draft), 400, 'VALIDATION_ERROR');
    expectError(await post(path('nope'), owner, draft), 404, 'NOT_FOUND');
    expectError(await post(path('description'), viewer, draft), 403, 'FORBIDDEN');
    expectError(await post(path('description', otherBusinessId), owner, draft), 404, 'NOT_FOUND');
  });
});

describe('what is already known (D42): "We found X, correct?"', () => {
  /** A business whose website card has the given values, not confirmed yet. */
  async function withCard(name: string, found: [string, unknown, 'high' | 'low'][]) {
    const id = await newBusiness(name);
    await answer(id, 'business_name', name);
    const scan = (await answer(id, 'website', 'smile-dental.example')).scan as WebsiteScan;
    await h.database.forBusiness(id).brainFoundItem.createMany({
      data: found.map(([targetKey, value, confidence], position) => ({
        businessId: id,
        scanId: scan.id,
        groupId: 'business',
        targetType: 'field',
        targetKey,
        label: targetKey,
        value: value as string,
        confidence,
        sourceUrl: 'https://smile-dental.example/',
        position,
      })),
    });
    await h.database.forBusiness(id).brainWebsiteScan.update({
      where: { id: scan.id },
      data: { state: 'completed', finishedAt: new Date(), jobId: null },
    });
    return id;
  }
  async function confirm(id: string, edits: Record<string, unknown> = {}) {
    const card = (await get(`${base(id)}/scan`)).body as WebsiteScanResult;
    const items = card.found?.groups.flatMap((group) => group.items) ?? [];
    const res = await post(`${base(id)}/scan/confirm`, owner, {
      items: items.map((item) =>
        item.label in edits ? { id: item.id, value: edits[item.label] } : { id: item.id },
      ),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }

  it('asks to confirm what the confirmed card filled; low confidence says so; one tap goes on', async () => {
    const id = await withCard('Known', [
      ['profile.industry', 'clinic_health', 'high'],
      ['locations.city', 'Chennai', 'low'],
      ['profile.description', 'Family dentist', 'high'],
    ]);
    // Not confirmed by anybody: not used.
    expect((await state(id)).found).toBeNull();
    await confirm(id);

    const industry = await state(id);
    expect(industry.currentQuestionId).toBe('industry');
    expect(industry.found).toEqual({
      questionId: 'industry',
      value: 'clinic_health',
      confidence: 'high',
      source: 'website',
    });
    expect(industry.answers.map((a) => a.questionId)).not.toContain('industry');

    const yes = async (current: OnboardingState) => {
      const res = await post(`${base(id)}/answers`, owner, {
        questionId: current.found?.questionId,
        value: current.found?.value,
        given: 'suggestion',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body as OnboardingState;
    };
    const city = await yes(industry);
    expect(city.found).toMatchObject({ questionId: 'city', value: 'Chennai', confidence: 'low' });
    const description = await yes(city);
    expect(description.found).toMatchObject({ value: 'Family dentist' });
    // Two words, but the user confirmed what we found: no follow-up question.
    const calls = h.aiProvider.calls.length;
    const next = await yes(description);
    expect(next).toMatchObject({ followUp: null, currentQuestionId: 'offerings', found: null });
    expect(h.aiProvider.calls.length).toBe(calls);
    expect((await brain(id)).fields['locations.city']).toMatchObject({ source: 'person' });
  });

  it('a value the user changed on the card is not in doubt; an edited answer replaces it', async () => {
    const id = await withCard('Known edit', [['profile.industry', 'education', 'low']]);
    await confirm(id, { 'profile.industry': 'clinic_health' });
    expect((await state(id)).found).toMatchObject({ value: 'clinic_health', confidence: 'high' });
    const res = await post(`${base(id)}/answers`, owner, {
      questionId: 'industry',
      value: 'beauty_wellness',
      given: 'suggestion_edited',
    });
    expect((res.body as OnboardingState).currentQuestionId).toBe('city');
    expect((await brain(id)).fields['profile.industry']).toMatchObject({
      value: 'beauty_wellness',
    });
  });

  it('a value from the Business Brain counts too, until the question is answered', async () => {
    const id = await newBusiness('Known brain');
    const patch = (fields: object) =>
      request(h.app).patch(`/api/v1/businesses/${id}/brain`).set(as(owner)).send({ fields });
    expect((await patch({ 'profile.businessName': 'Smile' })).status).toBe(200);
    expect((await state(id)).found).toEqual({
      questionId: 'business_name',
      value: 'Smile',
      confidence: 'high',
      source: 'brain',
    });
    const answered = await answer(id, 'business_name', 'Smile');
    expect(answered.found).toBeNull();
    // Going back to an answered question shows the answer, not a find.
    const back = await post(`${base(id)}/back`, owner, { questionId: 'business_name' });
    expect((back.body as OnboardingState).found).toBeNull();
  });
});

describe('website scan', () => {
  let scanBusiness: string;
  let firstScan: WebsiteScan;

  beforeAll(async () => {
    scanBusiness = await newBusiness('Scan');
  });

  it('the website answer starts a scan (https:// added) and queues the Day 9 job', async () => {
    const next = await answer(scanBusiness, 'website', 'smile-dental.example');
    expect(next.answers.find((a) => a.questionId === 'website')?.value).toBe(
      'https://smile-dental.example',
    );
    expect(next.scan).toMatchObject({ state: 'queued', canRetry: false, foundCount: 0 });
    firstScan = next.scan as WebsiteScan;
    const outbox = await inBusiness(scanBusiness, () =>
      getContext().db.outboxEvent.findFirst({ where: { jobName: 'brain.website_scan' } }),
    );
    expect(outbox?.payload).toMatchObject({ businessId: scanBusiness, scanId: firstScan.id });
    const res = await get(`${base(scanBusiness)}/scan`);
    expect(res.body as WebsiteScanResult).toEqual({ scan: firstScan, found: null });
  });

  it('the same address again keeps the scan; a new address replaces it', async () => {
    await post(`${base(scanBusiness)}/back`, owner, { questionId: 'website' });
    const same = await answer(scanBusiness, 'website', 'https://smile-dental.example');
    expect(same.scan?.id).toBe(firstScan.id);

    await post(`${base(scanBusiness)}/back`, owner, { questionId: 'website' });
    const other = await answer(scanBusiness, 'website', 'smile-dental-two.example');
    expect(other.scan?.id).not.toBe(firstScan.id);
    expect(other.scan?.url).toBe('https://smile-dental-two.example');
    const old = await h.database
      .forBusiness(scanBusiness)
      .brainWebsiteScan.findFirst({ where: { id: firstScan.id } });
    expect(old).toBeNull();
  });

  it('confirm before the scan completes is 409 scan_not_ready; retry needs a failed scan', async () => {
    expectError(
      await post(`${base(scanBusiness)}/scan/confirm`, owner, { items: [] }),
      409,
      'CONFLICT',
      'scan_not_ready',
    );
    expectError(
      await post(`${base(scanBusiness)}/scan/retry`),
      409,
      'CONFLICT',
      'scan_retry_not_allowed',
    );
  });

  it('a failed scan can be retried until the third scan', async () => {
    const current = (await state(scanBusiness)).scan as WebsiteScan;
    await finishScan(scanBusiness, current.id, 'failed');
    const failed = (await state(scanBusiness)).scan;
    expect(failed).toMatchObject({ state: 'failed', failureReason: 'unreachable', canRetry: true });

    const retry = await post(`${base(scanBusiness)}/scan/retry`);
    expect(retry.status, JSON.stringify(retry.body)).toBe(202);
    const third = retry.body as WebsiteScan;
    expect(third).toMatchObject({ state: 'queued', url: 'https://smile-dental-two.example' });

    await finishScan(scanBusiness, third.id, 'failed');
    expect((await state(scanBusiness)).scan?.canRetry).toBe(false);
    expectError(
      await post(`${base(scanBusiness)}/scan/retry`),
      409,
      'CONFLICT',
      'scan_retry_not_allowed',
    );
  });

  it('a completed scan shows its card; confirm saves the ticked items once', async () => {
    const id = await newBusiness('Scan confirm');
    const scan = (await answer(id, 'website', 'smile-dental.example')).scan as WebsiteScan;
    await finishScan(id, scan.id, 'completed');

    const card = (await get(`${base(id)}/scan`)).body as WebsiteScanResult;
    expect(card.scan).toMatchObject({ state: 'completed', foundCount: 2 });
    const items = card.found?.groups.flatMap((group) => group.items) ?? [];
    expect(items.map((item) => [item.label, item.selected])).toEqual([
      ['Service', false],
      ['Email', true],
    ]);

    expectError(
      await post(`${base(id)}/scan/confirm`, owner, { items: [{ id: 'nope' }] }),
      400,
      'VALIDATION_ERROR',
    );
    const email = items.find((item) => item.label === 'Email');
    const confirm = await post(`${base(id)}/scan/confirm`, owner, {
      items: [{ id: email?.id }],
    });
    expect(confirm.status, JSON.stringify(confirm.body)).toBe(200);
    const result = confirm.body as ConfirmFoundItemsResult;
    expect(result).toMatchObject({ savedFields: 1, savedItems: 0 });
    expect(result.brain.fields['contact.email']).toMatchObject({
      value: 'hello@smile-dental.example',
      source: 'ai',
    });
    expectError(
      await post(`${base(id)}/scan/confirm`, owner, { items: [] }),
      409,
      'CONFLICT',
      'already_confirmed',
    );
  });

  it('Viewers cannot confirm or retry (403); another business is 404', async () => {
    expectError(await post(`${base()}/scan/confirm`, viewer, { items: [] }), 403, 'FORBIDDEN');
    expectError(await post(`${base()}/scan/retry`, viewer), 403, 'FORBIDDEN');
    expectError(await get(`${base(otherBusinessId)}/scan`), 404, 'NOT_FOUND');
    expectError(
      await post(`${base(otherBusinessId)}/scan/confirm`, owner, { items: [] }),
      404,
      'NOT_FOUND',
    );
    expectError(await post(`${base(otherBusinessId)}/scan/retry`), 404, 'NOT_FOUND');
  });
});

describe('POST …/onboarding/finish', () => {
  it('needs the required questions (409 required_missing), then finishes once', async () => {
    const id = await newBusiness('Finish');
    await answer(id, 'business_name', 'Finish Line');
    const missing = await post(`${base(id)}/finish`);
    expectError(missing, 409, 'CONFLICT', 'required_missing');
    expect(
      (missing.body as { error: { details: { questionIds: string[] } } }).error.details.questionIds,
    ).toEqual(['industry', 'description', 'main_goal']);

    await answer(id, 'industry', 'retail_shop');
    await answer(id, 'description', 'A neighbourhood shop for everyday groceries and fresh fruit');
    await answer(id, 'main_goal', 'more_walk_ins');
    const done = await post(`${base(id)}/finish`);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const finished = done.body as OnboardingState;
    expect(finished).toMatchObject({ status: 'finished', currentQuestionId: null });
    expect(finished.finishedAt).not.toBeNull();

    const again = await post(`${base(id)}/finish`);
    expect(again.body).toEqual(finished);
    expectError(
      await post(`${base(id)}/answers`, owner, {
        questionId: 'city',
        value: 'Pune',
        given: 'typed',
      }),
      409,
      'CONFLICT',
      'onboarding_finished',
    );
    const activity = (await get(`/api/v1/businesses/${id}/activity?limit=100`))
      .body as ActivityList;
    expect(activity.data.filter((e) => e.action === 'onboarding.finished')).toHaveLength(1);
  });

  it('Viewer 403; another business 404', async () => {
    expectError(await post(`${base()}/finish`, viewer), 403, 'FORBIDDEN');
    expectError(await post(`${base(otherBusinessId)}/finish`), 404, 'NOT_FOUND');
  });
});

describe('GET …/dashboard/summary', () => {
  const summary = async (id: string, user: TestUser = owner) => {
    const res = await get(`/api/v1/businesses/${id}/dashboard/summary`, user);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as DashboardSummary;
  };

  it('a new business: zeros in its currency, this month in its timezone, the next steps', async () => {
    const id = await newBusiness('Dashboard');
    h.clock.now = new Date('2026-12-19T10:00:00.000Z');
    const empty = await summary(id);
    expect(empty).toMatchObject({
      onboardingStatus: 'in_progress',
      hasActivity: false,
      timezone: 'Asia/Kolkata',
      periodStart: '2026-11-30T18:30:00.000Z',
      periodEnd: '2026-12-31T18:30:00.000Z',
      metrics: {
        contacts: 0,
        newLeadsThisMonth: 0,
        customersThisMonth: 0,
        revenueThisMonth: { amountMinor: 0, currency: 'INR' },
        adSpendThisMonth: { amountMinor: 0, currency: 'INR' },
      },
    });
    expect(empty.nextSteps.map((s) => [s.id, s.permission, s.done])).toEqual([
      ['finish_onboarding', 'drafts.write', false],
      ['connect_facebook', 'business.owner', false],
      ['import_contacts', 'drafts.write', false],
      ['create_first_campaign', 'drafts.write', false],
    ]);
    h.clock.now = new Date();
  });

  it('a skipped question is a step until its Brain field has a value', async () => {
    const id = await newBusiness('Dashboard skip');
    await skip(id, 'city');
    const before = await summary(id);
    expect(before.nextSteps[1]).toMatchObject({
      id: 'answer_question:city',
      kind: 'answer_question',
      questionId: 'city',
      target: 'brain',
      done: false,
    });
    const patch = await request(h.app)
      .patch(`/api/v1/businesses/${id}/brain`)
      .set(as(owner))
      .send({ fields: { 'locations.city': 'Pune' } });
    expect(patch.status, JSON.stringify(patch.body)).toBe(200);
    expect((await summary(id)).nextSteps[1]).toMatchObject({
      id: 'answer_question:city',
      done: true,
    });
  });

  it('every member reads it; another business is 404', async () => {
    expect((await summary(businessId, viewer)).onboardingStatus).toBe('in_progress');
    expectError(
      await get(`/api/v1/businesses/${otherBusinessId}/dashboard/summary`),
      404,
      'NOT_FOUND',
    );
  });
});
