/**
 * Chat onboarding, website scan and dashboard routes (contracts shared/onboarding.ts,
 * shared/brain-sources.ts and shared/dashboard.ts; D18). One function per route; every response is
 * checked against the contract's schema.
 *
 * Answer, skip, back and finish return the whole new state, so the chat never re-fetches.
 */
import {
  confirmFoundItemsResultSchema,
  dashboardSummarySchema,
  onboardingStateSchema,
  onboardingSuggestionsSchema,
  websiteScanResultSchema,
  websiteScanSchema,
  type ConfirmFoundItemsRequest,
  type OnboardingAnswerRequest,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken } from './client';

const businessPath = (businessId: string) => `/businesses/${encodeURIComponent(businessId)}`;
const onboardingPath = (businessId: string) => `${businessPath(businessId)}/onboarding`;

export function createOnboardingEndpoints(getToken: GetToken) {
  const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

  /** POST …/onboarding/{skip|back}: one question ID, the new state back (drafts.write). */
  const questionStep =
    (step: 'skip' | 'back') => (businessId: string, questionId: string, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${onboardingPath(businessId)}/${step}`,
        body: { questionId },
        schema: onboardingStateSchema,
        idempotencyKey,
      });

  return {
    /** The chat's state: order, current question, answers, skips, progress, follow-up, scan. */
    getOnboarding: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: onboardingPath(businessId),
        schema: onboardingStateSchema,
        ...withSignal(signal),
      }),

    /** Saves the answer into the Brain as accepted (drafts.write). */
    answerOnboarding: (businessId: string, body: OnboardingAnswerRequest, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${onboardingPath(businessId)}/answers`,
        body,
        schema: onboardingStateSchema,
        idempotencyKey,
      }),

    /** Skips an optional question (409 `question_required` on a required one). */
    skipOnboardingQuestion: questionStep('skip'),

    /** Makes an earlier question current again; later answers are kept. */
    backToOnboardingQuestion: questionStep('back'),

    /** 3–4 suggestions for a describing question (AI, else the industry starter pack). */
    getOnboardingSuggestions: (businessId: string, questionId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${onboardingPath(businessId)}/suggestions/${encodeURIComponent(questionId)}`,
        schema: onboardingSuggestionsSchema,
        ...withSignal(signal),
      }),

    /** 409 `required_missing` with `details.questionIds` when a required answer is missing. */
    finishOnboarding: (businessId: string, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${onboardingPath(businessId)}/finish`,
        schema: onboardingStateSchema,
        idempotencyKey,
      }),

    /** The latest scan and, once completed, its confirm card. Any member. */
    getWebsiteScan: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${onboardingPath(businessId)}/scan`,
        schema: websiteScanResultSchema,
        ...withSignal(signal),
      }),

    /** Saves the ticked (or edited) items as accepted Brain values (drafts.write). */
    confirmWebsiteScan: (
      businessId: string,
      body: ConfirmFoundItemsRequest,
      idempotencyKey: string,
    ) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${onboardingPath(businessId)}/scan/confirm`,
        body,
        schema: confirmFoundItemsResultSchema,
        idempotencyKey,
      }),

    /** Runs a failed scan again (at most 3 scans; 409 `scan_retry_not_allowed`). */
    retryWebsiteScan: (businessId: string, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${onboardingPath(businessId)}/scan/retry`,
        schema: websiteScanSchema,
        idempotencyKey,
      }),

    /** Metrics for this month and the ordered next steps. Any member. */
    getDashboardSummary: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${businessPath(businessId)}/dashboard/summary`,
        schema: dashboardSummarySchema,
        ...withSignal(signal),
      }),
  };
}
