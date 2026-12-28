import {
  ONBOARDING_ANSWER_ISSUE_CODES,
  type DashboardSummary,
  type OnboardingState,
} from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { ApiRequestError, UserFacingError } from '@/lib/api/errors';
import {
  currentFollowUp,
  hasSuggestions,
  onboardingAnswerError,
  requiredMissingMessage,
  shouldOpenChat,
  toAnswers,
  toContractSource,
  toNextSteps,
  toQuestions,
} from './onboarding-adapter';

const actor = { type: 'user' as const, userId: null, name: 'Priya' };
const at = '2026-12-18T10:00:00.000Z';

function state(overrides: Partial<OnboardingState> = {}): OnboardingState {
  return {
    status: 'in_progress',
    questionOrder: ['business_name', 'website', 'instagram', 'industry', 'description'],
    currentQuestionId: 'description',
    answers: [
      {
        questionId: 'business_name',
        value: 'Green Leaf Café',
        given: 'typed',
        answeredAt: at,
        answeredBy: actor,
      },
      {
        questionId: 'description',
        value: 'Coffee.',
        given: 'suggestion_edited',
        answeredAt: at,
        answeredBy: actor,
      },
    ],
    skippedQuestionIds: ['website', 'instagram', 'description'],
    progress: { done: 4, total: 5 },
    followUp: { questionId: 'description', text: 'Say a bit more?' },
    scan: null,
    startedAt: at,
    finishedAt: null,
    ...overrides,
  };
}

describe('onboarding adapter', () => {
  it('takes the questions from the contract, in the server order', () => {
    const questions = toQuestions(state());
    expect(questions.map((q) => q.id)).toEqual([
      'business_name',
      'website',
      'instagram',
      'industry',
      'description',
    ]);
    expect(questions[0]).toMatchObject({ label: 'Business name', kind: 'plain', required: true });
    expect(questions[1]?.skipLabel).toBe('I do not have a website');
    expect(questions[3]?.options?.length).toBeGreaterThan(3);
    expect(() =>
      toQuestions(state({ questionOrder: ['business_name', 'from_the_future'] })),
    ).toThrow(UserFacingError);
  });

  it('maps answers, skips, sources and the follow-up', () => {
    const answers = toAnswers(state());
    expect(answers.website).toEqual({ status: 'skipped' });
    // An answer wins over a skipped follow-up.
    expect(answers.description).toEqual({
      status: 'answered',
      value: 'Coffee.',
      source: 'suggestionEdited',
    });
    expect(toContractSource('suggestionEdited')).toBe('suggestion_edited');
    expect(currentFollowUp(state())).toBe('Say a bit more?');
    expect(currentFollowUp(state({ currentQuestionId: 'industry' }))).toBeNull();
    expect(hasSuggestions('description')).toBe(true);
    expect(hasSuggestions('city')).toBe(false);
    expect(hasSuggestions(null)).toBe(false);
    expect(currentFollowUp(state({ followUp: { questionId: 'description', text: '   ' } }))).toBe(
      'Could you say a little more about what you do, for whom, and where?',
    );
  });

  it('maps ONBOARDING_ANSWER_ISSUE_CODES on path value', () => {
    for (const code of ONBOARDING_ANSWER_ISSUE_CODES) {
      const error = new ApiRequestError({
        status: 400,
        code: 'VALIDATION_ERROR',
        message: 'Invalid input',
        details: { issues: [{ path: 'value', code, message: 'Fallback' }] },
        requestId: 'req-1',
      });
      expect(onboardingAnswerError(error)).toBeTruthy();
    }
    const otherPath = new ApiRequestError({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Invalid input',
      details: { issues: [{ path: 'questionId', code: 'invalid_type', message: 'Bad' }] },
      requestId: 'req-1',
    });
    expect(onboardingAnswerError(otherPath)).toBeUndefined();
  });

  it('names the missing required questions of a 409 required_missing', () => {
    const missing = new ApiRequestError({
      status: 409,
      code: 'CONFLICT',
      message: 'Missing',
      requestId: null,
      details: { reason: 'required_missing', questionIds: ['description', 'main_goal'] },
    });
    expect(requiredMissingMessage(missing)).toBe(
      'Answer these before you finish: description, main goal.',
    );
    const bare = new ApiRequestError({
      status: 409,
      code: 'CONFLICT',
      message: 'Missing',
      requestId: null,
      details: { reason: 'required_missing' },
    });
    expect(requiredMissingMessage(bare)).toMatch(/required questions/);
    expect(requiredMissingMessage(new Error('x'))).toBeUndefined();
  });

  it('links next steps only with the permission and a built screen', () => {
    const summary: DashboardSummary = {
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
      nextSteps: [
        {
          id: 'answer_question:phone',
          kind: 'answer_question',
          label: 'Add your phone',
          description: null,
          done: false,
          target: 'brain',
          questionId: 'phone',
          permission: 'drafts.write',
        },
        {
          id: 'connect_facebook',
          kind: 'connect_facebook',
          label: 'Connect Facebook',
          description: 'Needed for ads.',
          done: false,
          target: 'connected_accounts',
          questionId: null,
          permission: 'business.owner',
        },
        {
          id: 'create_first_campaign',
          kind: 'create_first_campaign',
          label: 'Create your first campaign',
          description: null,
          done: false,
          target: 'meta_campaign_new',
          questionId: null,
          permission: 'drafts.write',
        },
      ],
    };
    const editor = toNextSteps(summary, 'b1', 'editor');
    expect(editor[0]).toMatchObject({ href: '/b/b1/brain', actionLabel: 'Add it' });
    expect(editor[1]).toMatchObject({ href: undefined, description: 'Needed for ads.' });
    expect(toNextSteps(summary, 'b1', 'admin')[1]?.href).toBeUndefined();
    expect(toNextSteps(summary, 'b1', 'owner')[1]).toMatchObject({
      href: '/b/b1/settings/connections',
      actionLabel: 'Connect',
    });
    expect(editor[2]).toMatchObject({ href: '/b/b1/ads', actionLabel: 'Create' });
    expect(toNextSteps(summary, 'b1', 'viewer').some(({ href }) => href)).toBe(false);

    expect(shouldOpenChat(summary, 'editor')).toBe(true);
    expect(shouldOpenChat(summary, 'viewer')).toBe(false);
    expect(shouldOpenChat({ ...summary, onboardingStatus: 'finished' }, 'owner')).toBe(false);
  });
});
