import { describe, expect, it } from 'vitest';
import { BRAIN_FIELD_VALUE_SCHEMAS, brainFieldDefinition, INDUSTRY_OPTIONS } from './brain.js';
import { ONBOARDING_STARTER_PACK } from './onboarding-starter-pack.js';
import { dashboardSummarySchema } from './dashboard.js';
import {
  ONBOARDING_QUESTIONS,
  onboardingAnswerRequestSchema,
  onboardingStateSchema,
  onboardingSuggestionsSchema,
} from './onboarding.js';

describe('chat onboarding questions (D18)', () => {
  it('starts with the business name then the website, ids unique, each saving into a Brain field', () => {
    expect(ONBOARDING_QUESTIONS.slice(0, 2).map((q) => q.id)).toEqual(['business_name', 'website']);
    expect(new Set(ONBOARDING_QUESTIONS.map((q) => q.id)).size).toBe(ONBOARDING_QUESTIONS.length);
    for (const question of ONBOARDING_QUESTIONS) {
      expect(BRAIN_FIELD_VALUE_SCHEMAS[question.brainField]).toBeDefined();
      expect(brainFieldDefinition(question.brainField).readOnly).toBe(false);
    }
  });

  it('required questions are exactly the required Brain fields', () => {
    for (const question of ONBOARDING_QUESTIONS) {
      expect(question.required).toBe(brainFieldDefinition(question.brainField).required);
    }
  });

  it('only describing questions get suggestions; choice chips are valid Brain values', () => {
    for (const question of ONBOARDING_QUESTIONS) {
      expect(question.suggestions).toBe(question.kind === 'describing');
      if (question.kind === 'choice') {
        const schema = BRAIN_FIELD_VALUE_SCHEMAS[question.brainField];
        for (const option of question.options ?? []) {
          const value = question.multiple === true ? [option.value] : option.value;
          expect(schema.safeParse(value).success).toBe(true);
        }
      }
    }
  });

  it('answers: known question, text or chips', () => {
    expect(
      onboardingAnswerRequestSchema.safeParse({
        questionId: 'tone',
        value: ['friendly'],
        given: 'chip',
      }).success,
    ).toBe(true);
    expect(
      onboardingAnswerRequestSchema.safeParse({ questionId: 'nope', value: 'x', given: 'typed' })
        .success,
    ).toBe(false);
    expect(
      onboardingAnswerRequestSchema.safeParse({
        questionId: 'business_name',
        value: '  ',
        given: 'typed',
      }).success,
    ).toBe(false);
  });

  it('parses a state with a running scan and a follow-up', () => {
    const state = {
      status: 'in_progress',
      questionOrder: ONBOARDING_QUESTIONS.filter((q) => q.onlyWithoutWebsite !== true).map(
        (q) => q.id,
      ),
      currentQuestionId: 'description',
      answers: [
        {
          questionId: 'business_name',
          value: 'GrowSpark',
          given: 'typed',
          answeredAt: '2026-12-18T10:00:00.000Z',
          answeredBy: {
            type: 'user',
            userId: '01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1b',
            name: 'Asha',
          },
        },
      ],
      skippedQuestionIds: [],
      progress: { done: 1, total: 14 },
      followUp: { questionId: 'description', text: 'Who do you mostly work with?' },
      scan: {
        id: '01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1c',
        url: 'https://growspark.tech/',
        state: 'running',
        failureReason: null,
        canRetry: false,
        foundCount: 0,
        confirmedAt: null,
        startedAt: '2026-12-18T10:00:10.000Z',
        finishedAt: null,
      },
      startedAt: '2026-12-18T09:59:00.000Z',
      finishedAt: null,
    };
    expect(onboardingStateSchema.safeParse(state).success).toBe(true);
    expect(
      onboardingSuggestionsSchema.safeParse({
        questionId: 'description',
        items: ['a', 'b', 'c', 'd', 'e'],
        from: 'ai',
      }).success,
    ).toBe(false);
  });

  it('the empty dashboard: zeros and next steps with a permission', () => {
    const zero = { amountMinor: 0, currency: 'INR' };
    expect(
      dashboardSummarySchema.safeParse({
        onboardingStatus: 'finished',
        hasActivity: false,
        timezone: 'Asia/Kolkata',
        periodStart: '2026-11-30T18:30:00.000Z',
        periodEnd: '2026-12-31T18:30:00.000Z',
        metrics: {
          contacts: 0,
          newLeadsThisMonth: 0,
          customersThisMonth: 0,
          revenueThisMonth: zero,
          adSpendThisMonth: zero,
        },
        nextSteps: [
          {
            id: 'connect_facebook',
            kind: 'connect_facebook',
            label: 'Connect Facebook',
            description: null,
            done: false,
            target: 'connected_accounts',
            questionId: null,
            permission: 'business.owner',
          },
        ],
      }).success,
    ).toBe(true);
  });
});

describe('the industry starter pack and follow-ups (day 10)', () => {
  const describing = ONBOARDING_QUESTIONS.filter((q) => q.kind === 'describing');

  it('has 3–4 suggestions for every industry and describing question, within its length', () => {
    const industries = [...INDUSTRY_OPTIONS.map((o) => o.value)].sort();
    expect(Object.keys(ONBOARDING_STARTER_PACK).sort()).toEqual(industries);
    for (const pack of Object.values(ONBOARDING_STARTER_PACK)) {
      expect(Object.keys(pack).sort()).toEqual(describing.map((q) => q.id).sort());
      for (const question of describing) {
        const items = pack[question.id as keyof typeof pack];
        expect(items.length).toBeGreaterThanOrEqual(3);
        expect(items.length).toBeLessThanOrEqual(4);
        for (const item of items) {
          expect(BRAIN_FIELD_VALUE_SCHEMAS[question.brainField].safeParse(item).success).toBe(true);
        }
      }
    }
  });

  it('every describing question has its own follow-up wording', () => {
    for (const question of describing) {
      expect(question.followUpPrompt).toMatch(/\?$/);
    }
    expect(ONBOARDING_QUESTIONS.filter((q) => q.followUpPrompt !== undefined)).toHaveLength(
      describing.length,
    );
  });
});
