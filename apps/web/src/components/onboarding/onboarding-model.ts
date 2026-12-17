/**
 * Chat onboarding view model (Week 2, day 10; V1 plan 3.8; Week 2 Backend Plan D9 and day 10).
 *
 * UI types, not the API shape. The plan keeps the questions as data in packages/contracts (id,
 * text, type, the Brain field it fills, required or not, where suggestions come from) and the
 * server owns the current question, the answers and the progress (GET …/onboarding). None of that
 * is on `main` yet (contract-requests/onboarding-and-dashboard.md), so the components take the
 * questions, answers, current question and progress as props, and one adapter will map the
 * official shapes here. Nothing in this file decides the question list or its order.
 */

/**
 * Plain: typed, no suggestions (name, phone, city). Url: a typed link (website, or Instagram when
 * there is no website). Choice: tap chips, one or several. Describing: 3–4 suggestions to tap or
 * edit, plus free typing.
 */
export type OnboardingQuestionKind = 'plain' | 'url' | 'choice' | 'describing';

export type OnboardingChoice = { value: string; label: string };

export type OnboardingQuestion = {
  id: string;
  /** The chat bubble ("What is your business called?"). */
  prompt: string;
  /** Short name for the answer and the summary card ("Business name"). */
  label: string;
  kind: OnboardingQuestionKind;
  /** Required questions cannot be skipped and must be answered before finish. */
  required: boolean;
  /** Choice questions: several chips may be picked. */
  multiple?: boolean | undefined;
  /** Choice questions: the chips, in order. */
  options?: readonly OnboardingChoice[] | undefined;
  placeholder?: string | undefined;
  maxLength?: number | undefined;
  /** Text of the skip button ("I don't have a website"). Defaults to "Skip". */
  skipLabel?: string | undefined;
};

/** How an answer was given (Week 2 Backend Plan, `onboarding_progress`). */
export type OnboardingAnswerSource = 'typed' | 'chip' | 'suggestion' | 'suggestionEdited';

export type OnboardingAnswerValue = string | readonly string[];

export type OnboardingAnswer =
  | { status: 'answered'; value: OnboardingAnswerValue; source: OnboardingAnswerSource }
  | { status: 'skipped' };

/** As the server reports it. The UI never computes or estimates progress itself. */
export type OnboardingProgress = { done: number; total: number };

const DEFAULT_MAX_LENGTH = 2000;

/** Adds https:// when the scheme is missing; null for anything that is not an http(s) address. */
export function normaliseUrl(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === '' || /\s/.test(trimmed)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  // A public address has a dot in its host name ("example.in"); "localhost" or "foo" does not.
  if (!url.hostname.includes('.') || url.hostname.startsWith('.') || url.hostname.endsWith('.')) {
    return null;
  }
  return url.toString();
}

/**
 * Client-side check before sending, so the user gets an instant message. The server validates
 * again (rule 10); its VALIDATION_ERROR is shown the same way.
 */
export function validateAnswer(
  question: OnboardingQuestion,
  value: OnboardingAnswerValue,
): string | null {
  const maxLength = question.maxLength ?? DEFAULT_MAX_LENGTH;
  if (question.kind === 'choice') {
    const picked = typeof value === 'string' ? [value] : value;
    if (picked.length === 0) {
      return question.multiple ? 'Pick at least one option.' : 'Pick an option.';
    }
    if (!question.multiple && picked.length > 1) return 'Pick one option.';
    const known = new Set((question.options ?? []).map((option) => option.value));
    if (picked.some((item) => !known.has(item))) return 'Pick one of the options shown.';
    return null;
  }

  if (typeof value !== 'string') return 'Type an answer.';
  const text = value.trim();
  if (text === '') return 'Type an answer.';
  if (text.length > maxLength) {
    return `Keep it under ${String(maxLength)} characters.`;
  }
  if (question.kind === 'url' && normaliseUrl(text) === null) {
    return 'Enter a web address, for example example.in.';
  }
  return null;
}

/** The answer as the chat and the summary card show it: chip values become their labels. */
export function formatAnswer(question: OnboardingQuestion, value: OnboardingAnswerValue): string {
  if (typeof value === 'string') {
    if (question.kind !== 'choice') return value;
    return question.options?.find((option) => option.value === value)?.label ?? value;
  }
  const labels = new Map((question.options ?? []).map((option) => [option.value, option.label]));
  return value.map((item) => labels.get(item) ?? item).join(', ');
}

/** Required questions that are not answered yet (a skipped required question counts as missing). */
export function missingRequired(
  questions: readonly OnboardingQuestion[],
  answers: Readonly<Record<string, OnboardingAnswer>>,
): OnboardingQuestion[] {
  return questions.filter(
    (question) => question.required && answers[question.id]?.status !== 'answered',
  );
}
