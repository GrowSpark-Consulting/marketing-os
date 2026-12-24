/**
 * Contract → chat view model (contracts shared/onboarding.ts and shared/dashboard.ts; D18).
 *
 * The questions are data in the contract (ONBOARDING_QUESTIONS); their wording, chips and budget
 * ranges are draft until Raja confirms, so nothing here copies or rewrites them. The server decides
 * the order and the current question; this file only reshapes what it sends.
 */
import {
  hasPermission,
  ONBOARDING_ANSWER_ISSUE_CODES,
  ONBOARDING_QUESTIONS,
  type DashboardSummary,
  type NextStep as ContractNextStep,
  type OnboardingAnswerRequest,
  type OnboardingState,
  type Role,
} from '@marketing-os/contracts';
import {
  describeIssueCode,
  moduleConflictReason,
  UserFacingError,
  validationIssues,
  type ApiRequestError,
} from '@/lib/api/errors';
import type { NextStep } from './next-steps-checklist';
import type {
  OnboardingAnswer,
  OnboardingAnswerSource,
  OnboardingQuestion,
} from './onboarding-model';

/** Skip-button text per question; "Skip" for the others. */
const SKIP_LABELS: Readonly<Record<string, string>> = {
  website: 'I do not have a website',
  instagram: 'I do not have Instagram',
};

const CONTRACT_QUESTIONS = new Map(ONBOARDING_QUESTIONS.map((question) => [question.id, question]));

/** The chat's question for a contract question ID; undefined for one this app does not know. */
function toQuestion(id: string): OnboardingQuestion | undefined {
  const question = CONTRACT_QUESTIONS.get(id);
  if (question === undefined) return undefined;
  return {
    id: question.id,
    prompt: question.prompt,
    label: question.shortLabel,
    kind: question.kind,
    required: question.required,
    multiple: question.multiple,
    options: question.options,
    placeholder: question.placeholder,
    maxLength: question.maxLength,
    skipLabel: SKIP_LABELS[question.id],
  };
}

/** The question asked by this business, in the server's order. */
export function toQuestions(state: OnboardingState): OnboardingQuestion[] {
  const questions = state.questionOrder.map(toQuestion);
  // A question this build does not know means the server is newer: ask for a reload rather than
  // show a chat with a hole in it.
  if (questions.some((question) => question === undefined)) {
    throw new UserFacingError('Onboarding was updated. Reload the page to continue.');
  }
  return questions.filter((question) => question !== undefined);
}

/** Whether the server's current question has suggestions (describing questions). */
export function hasSuggestions(questionId: string | null): boolean {
  if (questionId === null) return false;
  return CONTRACT_QUESTIONS.get(questionId)?.suggestions ?? false;
}

const FROM_CONTRACT_SOURCE: Readonly<
  Record<OnboardingAnswerRequest['given'], OnboardingAnswerSource>
> = {
  typed: 'typed',
  chip: 'chip',
  suggestion: 'suggestion',
  suggestion_edited: 'suggestionEdited',
};

const TO_CONTRACT_SOURCE: Readonly<
  Record<OnboardingAnswerSource, OnboardingAnswerRequest['given']>
> = {
  typed: 'typed',
  chip: 'chip',
  suggestion: 'suggestion',
  suggestionEdited: 'suggestion_edited',
};

export function toContractSource(source: OnboardingAnswerSource): OnboardingAnswerRequest['given'] {
  return TO_CONTRACT_SOURCE[source];
}

/**
 * Answers and skips by question ID. A question with an answer is answered even when it is also in
 * the skipped list (skipping a follow-up keeps the first answer).
 */
export function toAnswers(state: OnboardingState): Record<string, OnboardingAnswer> {
  const answers: Record<string, OnboardingAnswer> = {};
  for (const id of state.skippedQuestionIds) answers[id] = { status: 'skipped' };
  for (const answer of state.answers) {
    answers[answer.questionId] = {
      status: 'answered',
      value: answer.value,
      source: FROM_CONTRACT_SOURCE[answer.given],
    };
  }
  return answers;
}

/** The follow-up text for the current question, falling back to `followUpPrompt`. */
export function currentFollowUp(state: OnboardingState): string | null {
  if (state.followUp === null || state.followUp.questionId !== state.currentQuestionId) {
    return null;
  }
  const text = state.followUp.text.trim();
  if (text !== '') return text;
  return CONTRACT_QUESTIONS.get(state.currentQuestionId)?.followUpPrompt ?? null;
}

type OnboardingAnswerIssueCode = (typeof ONBOARDING_ANSWER_ISSUE_CODES)[number];

export const ONBOARDING_ANSWER_ISSUE_MESSAGES: Readonly<Record<OnboardingAnswerIssueCode, string>> =
  {
    invalid_type: 'Please enter a valid answer for this question.',
    invalid_option: 'One of the chosen options is not available. Please pick from the list.',
    too_many_choices: 'Please select fewer options.',
    too_long: 'Your answer is too long. Please shorten it.',
    invalid_url: 'Enter a valid website address (for example https://example.com).',
    invalid_phone: 'Enter a valid phone number.',
  };

const ONBOARDING_ISSUE_SET = new Set<string>(ONBOARDING_ANSWER_ISSUE_CODES);

/**
 * Extracts a user-facing validation message for a 400 `VALIDATION_ERROR` on `value`
 * (`ONBOARDING_ANSWER_ISSUE_CODES`).
 */
export function onboardingAnswerError(error: unknown): string | undefined {
  const issue = validationIssues(error).find((item) => item.path === 'value');
  if (!issue) return undefined;
  if (ONBOARDING_ISSUE_SET.has(issue.code)) {
    return ONBOARDING_ANSWER_ISSUE_MESSAGES[issue.code as OnboardingAnswerIssueCode];
  }
  return describeIssueCode(issue);
}

/**
 * 409 `required_missing`: the sentence naming the questions still to answer (from
 * `details.questionIds`). Undefined for any other error.
 */
export function requiredMissingMessage(error: unknown): string | undefined {
  if (moduleConflictReason(error) !== 'required_missing') return undefined;
  const details = (error as ApiRequestError).details;
  const ids =
    typeof details === 'object' &&
    details !== null &&
    'questionIds' in details &&
    Array.isArray(details.questionIds)
      ? details.questionIds.filter((id): id is string => typeof id === 'string')
      : [];
  const labels = ids.flatMap((id) => {
    const question = CONTRACT_QUESTIONS.get(id);
    return question ? [question.shortLabel.toLowerCase()] : [];
  });
  if (labels.length === 0) return 'Answer the required questions before you finish.';
  return `Answer these before you finish: ${labels.join(', ')}.`;
}

// ---- Dashboard -------------------------------------------------------------------------------------

/** Where a next step leads, below /b/{businessId}. Null: that screen is not built yet. */
const TARGET_PATHS: Readonly<Record<ContractNextStep['target'], string | null>> = {
  onboarding: '/onboarding',
  brain: '/brain',
  connected_accounts: '/settings/connections',
  contacts_import: '/contacts/import',
  meta_campaign_new: null,
};

const ACTION_LABELS: Readonly<Record<ContractNextStep['kind'], string>> = {
  finish_onboarding: 'Continue',
  answer_question: 'Add it',
  confirm_scan: 'Review',
  review_brain_drafts: 'Review',
  connect_facebook: 'Connect',
  import_contacts: 'Import',
  create_first_campaign: 'Create',
};

/**
 * The checklist's steps, in the server's order. A step links to its screen only when the member
 * has the step's permission and the screen exists; the API checks the permission again.
 */
export function toNextSteps(summary: DashboardSummary, businessId: string, role: Role): NextStep[] {
  return summary.nextSteps.map((step) => {
    const path = TARGET_PATHS[step.target];
    const allowed = hasPermission(role, step.permission);
    return {
      id: step.id,
      label: step.label,
      description: step.description ?? undefined,
      done: step.done,
      href:
        path !== null && allowed && !step.done
          ? `/b/${encodeURIComponent(businessId)}${path}`
          : undefined,
      actionLabel: ACTION_LABELS[step.kind],
    };
  });
}

/** Owners, Admins and Editors answer the chat; Viewers see the dashboard (D18). */
export function shouldOpenChat(summary: DashboardSummary, role: Role): boolean {
  return summary.onboardingStatus === 'in_progress' && hasPermission(role, 'drafts.write');
}
