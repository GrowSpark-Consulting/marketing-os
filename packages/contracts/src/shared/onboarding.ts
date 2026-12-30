/**
 * Chat onboarding (V1 plan 3.8; Week 2 plan days 9–10; D18). Requested by Developer B
 * (apps/web/docs/contract-requests/onboarding-and-dashboard.md).
 *
 * GET  /api/v1/businesses/{businessId}/onboarding                              → onboardingStateSchema (any member)
 * POST /api/v1/businesses/{businessId}/onboarding/answers   onboardingAnswerRequestSchema → onboardingStateSchema (Owner, Admin, Editor)
 * POST /api/v1/businesses/{businessId}/onboarding/skip      onboardingQuestionRequestSchema → onboardingStateSchema (Owner, Admin, Editor)
 * POST /api/v1/businesses/{businessId}/onboarding/back      onboardingQuestionRequestSchema → onboardingStateSchema (Owner, Admin, Editor)
 * GET  /api/v1/businesses/{businessId}/onboarding/suggestions/{questionId}     → onboardingSuggestionsSchema (Owner, Admin, Editor)
 * GET  /api/v1/businesses/{businessId}/onboarding/suggested-choice/{questionId} → onboardingSuggestedChoiceSchema (Owner, Admin, Editor)
 * POST /api/v1/businesses/{businessId}/onboarding/answers/{questionId}/write  onboardingWriteRequestSchema → onboardingWriteResultSchema (Owner, Admin, Editor)
 * POST /api/v1/businesses/{businessId}/onboarding/finish                       → onboardingStateSchema (Owner, Admin, Editor)
 * GET  /api/v1/businesses/{businessId}/onboarding/scan                         → websiteScanResultSchema (any member)
 * POST /api/v1/businesses/{businessId}/onboarding/scan/confirm  confirmFoundItemsRequestSchema → confirmFoundItemsResultSchema (Owner, Admin, Editor)
 * POST /api/v1/businesses/{businessId}/onboarding/scan/retry                   → 202 websiteScanSchema (Owner, Admin, Editor)
 *
 * The chat
 * - A scripted chat, one question at a time (ONBOARDING_QUESTIONS, in order). The questions are
 *   data: the web app renders them from this file; the server decides which question is current.
 *   Progress lives on the server, so the user can resume on any device.
 * - Every answer is saved straight into the Business Brain as accepted (`source: person`), because
 *   the user typed or chose it. Answers and skips return the new state, so the client never
 *   re-fetches.
 * - AI only helps to answer: suggestions and Write with AI (describing questions), one suggested choice with
 *   its reason (choice questions, D42), the website scan, and one follow-up when a describing answer is
 *   too short or vague. The chat itself needs no AI, so it works when AI is down; suggestions then come
 *   from the industry starter pack, and a choice question simply has no suggestion. Onboarding never
 *   shows a cost notice and never returns AI_CONFIRM_REQUIRED or AI_ALLOWANCE_REACHED: AI work is
 *   counted in credits and falls back to the starter pack instead.
 * - Already known (D42): when the Brain has a value for the current question that was not given in the chat
 *   (usually from the confirmed website card), the state's `found` holds it. Ask "We found X — correct?"
 *   instead of the full question. Yes: POST …/answers with that value and `given: suggestion`; edited:
 *   `given: suggestion_edited`. Read the state again after POST …/scan/confirm.
 * - No website: when the website question is skipped, the Instagram question becomes current (it is
 *   in `questionOrder` only then; `progress.total` grows by one). The link is saved as a social link
 *   and read only after Connect with Facebook (D8 in the Week 2 plan, here D18).
 * - Back: makes an earlier question current again; later answers are kept. After answering it, the
 *   chat goes to the first question that is neither answered nor skipped (or the summary).
 * - Follow-up: when a describing answer is too vague, the answer is saved and `followUp` asks one
 *   more thing; the same question stays current. Answering it again replaces the saved answer;
 *   skipping it keeps the first answer (the question does not count as skipped). One follow-up per
 *   question at most.
 * - `currentQuestionId: null` and `status: in_progress` means every question is answered or skipped:
 *   show the summary card, then POST …/finish.
 * - Finish needs the required questions answered (409 `required_missing`, `details.questionIds`). It
 *   does not need the scan card confirmed; an unconfirmed card stays available until a new scan.
 *   Finish again on a finished onboarding returns the state unchanged.
 * - After finish, GET still returns the state (`status: finished`); answers stay editable in the
 *   Business Brain, not here (answers after finish are 409 `onboarding_finished`).
 * - The web app sends members who may answer (Owner, Admin, Editor) to the chat while `status` is
 *   `in_progress`; Viewers see the dashboard.
 *
 * Website scan
 * - Answering the website question starts the scan (a new URL cancels a running scan and replaces
 *   the old card). The chat continues meanwhile; `scan` in the state shows its progress (no
 *   percentage). When `completed`, GET …/onboarding/scan returns the card (brain-sources.ts).
 * - A failed scan has a `failureReason`; `canRetry` says whether POST …/scan/retry is allowed (at
 *   most 3 scans per onboarding). The chat says it in plain words and moves on.
 *
 * Idempotency-Key (D15) on answers, skip, back, finish, scan/confirm and scan/retry.
 * Errors: 400 VALIDATION_ERROR (`details.issues[].path` ['value'], codes such as `invalid_option`,
 * `invalid_url`), 401, 403 (Viewer), 404, 409 CONFLICT with ONBOARDING_CONFLICT_REASONS, 503.
 */
import { z } from 'zod';
import { activityActorSchema } from './activity.js';
import {
  AD_BUDGET_OPTIONS,
  GOAL_OPTIONS,
  INDUSTRY_OPTIONS,
  LANGUAGE_OPTIONS,
  REACH_OPTIONS,
  TONE_OPTIONS,
  type BrainFieldKey,
  type ChoiceOption,
} from './brain.js';
import { FOUND_ITEM_CONFIDENCES, foundItemsSchema } from './brain-sources.js';

const isoDate = z.iso.datetime({ offset: false });

export const ONBOARDING_QUESTION_KINDS = ['plain', 'url', 'choice', 'describing'] as const;
export type OnboardingQuestionKind = (typeof ONBOARDING_QUESTION_KINDS)[number];

export interface OnboardingQuestion {
  readonly id: string;
  readonly kind: OnboardingQuestionKind;
  /** What the chat asks. Draft wording, Raja to confirm (D18). */
  readonly prompt: string;
  /** Short label for the summary card. */
  readonly shortLabel: string;
  /** The Brain field the answer is saved into. */
  readonly brainField: BrainFieldKey;
  readonly required: boolean;
  /** Choice: several chips may be chosen. */
  readonly multiple?: boolean;
  /** Choice: the chips (values are the Brain field's values). */
  readonly options?: readonly ChoiceOption[];
  /** Choice with `multiple`: most chips. */
  readonly maxChoices?: number;
  /** Plain, url, describing: most characters. */
  readonly maxLength?: number;
  readonly placeholder?: string;
  /** Describing questions get 3–4 suggestions (AI, else the industry starter pack). */
  readonly suggestions: boolean;
  /** Asked only when the website question was skipped. */
  readonly onlyWithoutWebsite?: boolean;
  /**
   * Describing questions: the follow-up asked when the answer is too short and the AI cannot write
   * one (unavailable, paused or rate-limited). Draft wording, Raja to confirm (D18).
   */
  readonly followUpPrompt?: string;
}

/**
 * The questions, in order (D18: the Week 2 plan's D9 order, with city, what makes you different and
 * phone added from V1 plan 3.8). The confirm card appears when the scan is ready; the summary card
 * after the last question; connect accounts (optional) and the dashboard after finish.
 */
export const ONBOARDING_QUESTIONS: readonly OnboardingQuestion[] = Object.freeze([
  {
    id: 'business_name',
    kind: 'plain',
    prompt: "What's the name of your business?",
    shortLabel: 'Business name',
    brainField: 'profile.businessName',
    required: true,
    maxLength: 100,
    suggestions: false,
  },
  {
    id: 'website',
    kind: 'url',
    prompt: "Do you have a website? Paste the link and I'll read it while we continue.",
    shortLabel: 'Website',
    brainField: 'links.website',
    required: false,
    maxLength: 2048,
    placeholder: 'yourbusiness.com',
    suggestions: false,
  },
  {
    id: 'instagram',
    kind: 'url',
    prompt: 'No problem. Do you have an Instagram page? Paste its link.',
    shortLabel: 'Instagram',
    brainField: 'links.instagram',
    required: false,
    maxLength: 2048,
    placeholder: 'instagram.com/yourbusiness',
    suggestions: false,
    onlyWithoutWebsite: true,
  },
  {
    id: 'industry',
    kind: 'choice',
    prompt: 'Which industry are you in?',
    shortLabel: 'Industry',
    brainField: 'profile.industry',
    required: true,
    multiple: false,
    options: INDUSTRY_OPTIONS,
    suggestions: false,
  },
  {
    id: 'city',
    kind: 'plain',
    prompt: 'Which city are you based in?',
    shortLabel: 'City',
    brainField: 'locations.city',
    required: false,
    maxLength: 100,
    suggestions: false,
  },
  {
    id: 'description',
    kind: 'describing',
    prompt: 'How would you describe your business to a new customer?',
    shortLabel: 'Description',
    brainField: 'profile.description',
    required: true,
    maxLength: 2000,
    suggestions: true,
    followUpPrompt: 'Could you say a little more about what you do, for whom, and where?',
  },
  {
    id: 'offerings',
    kind: 'describing',
    prompt: 'What do you sell? Your main services or products.',
    shortLabel: 'What you sell',
    brainField: 'profile.offerings',
    required: false,
    maxLength: 2000,
    suggestions: true,
    followUpPrompt: 'Could you name your main services or products, and what a customer gets?',
  },
  {
    id: 'differentiator',
    kind: 'describing',
    prompt: 'What makes you different from others like you?',
    shortLabel: 'What makes you different',
    brainField: 'profile.differentiator',
    required: false,
    maxLength: 1000,
    suggestions: true,
    followUpPrompt: 'What do customers say they like about you compared with others?',
  },
  {
    id: 'customers',
    kind: 'describing',
    prompt: 'Who are your customers?',
    shortLabel: 'Customers',
    brainField: 'profile.customers',
    required: false,
    maxLength: 1000,
    suggestions: true,
    followUpPrompt:
      'Could you say a little more about them, such as their age, where they live or what they need?',
  },
  {
    id: 'reach',
    kind: 'choice',
    prompt: 'Which areas do you serve?',
    shortLabel: 'Areas served',
    brainField: 'locations.reach',
    required: false,
    multiple: false,
    options: REACH_OPTIONS,
    suggestions: false,
  },
  {
    id: 'main_goal',
    kind: 'choice',
    prompt: 'What do you want most from marketing right now?',
    shortLabel: 'Main goal',
    brainField: 'goals.mainGoal',
    required: true,
    multiple: false,
    options: GOAL_OPTIONS,
    suggestions: false,
  },
  {
    id: 'tone',
    kind: 'choice',
    prompt: 'How should your posts and ads sound? Pick up to three.',
    shortLabel: 'Tone',
    brainField: 'tone.voice',
    required: false,
    multiple: true,
    maxChoices: 3,
    options: TONE_OPTIONS,
    suggestions: false,
  },
  {
    id: 'languages',
    kind: 'choice',
    prompt: 'Which languages do your customers prefer?',
    shortLabel: 'Languages',
    brainField: 'tone.languages',
    required: false,
    multiple: true,
    maxChoices: 5,
    options: LANGUAGE_OPTIONS,
    suggestions: false,
  },
  {
    id: 'ad_budget',
    kind: 'choice',
    prompt: 'About how much do you spend on ads each month?',
    shortLabel: 'Monthly ad budget',
    brainField: 'goals.monthlyAdBudget',
    required: false,
    multiple: false,
    options: AD_BUDGET_OPTIONS,
    suggestions: false,
  },
  {
    id: 'phone',
    kind: 'plain',
    prompt: 'Which phone number should customers call?',
    shortLabel: 'Phone',
    brainField: 'contact.phone',
    required: false,
    maxLength: 32,
    placeholder: '98765 43210',
    suggestions: false,
  },
]);

export const ONBOARDING_QUESTION_IDS = ONBOARDING_QUESTIONS.map((question) => question.id);
export const onboardingQuestionIdSchema = z
  .string()
  .refine((id) => ONBOARDING_QUESTION_IDS.includes(id), { error: 'Unknown question' });

export function onboardingQuestion(id: string): OnboardingQuestion {
  const question = ONBOARDING_QUESTIONS.find((candidate) => candidate.id === id);
  if (question === undefined) throw new Error(`Unknown onboarding question ${id}`);
  return question;
}

export const ONBOARDING_CONFLICT_REASONS = [
  /** Skip on a required question. */
  'question_required',
  /** Finish with required questions missing; `details.questionIds`. */
  'required_missing',
  /** A question that is not in this business's order (e.g. Instagram after a website was given). */
  'question_not_available',
  /** Answer, skip or back after finish (edit in the Business Brain instead). */
  'onboarding_finished',
  /** Retry when the last scan did not fail, or after the third scan. */
  'scan_retry_not_allowed',
  /** Confirm when there is no completed scan. */
  'scan_not_ready',
  'already_confirmed',
] as const;

/** Website scans per onboarding: the first one and its retries or new addresses (D18). */
export const ONBOARDING_MAX_SCANS = 3;

/**
 * A describing answer with fewer words than this is "too short": the answer is saved and one
 * follow-up is asked (`followUp` in the state). Once per question.
 */
export const ONBOARDING_FOLLOW_UP_MIN_WORDS = 6;

/** The AI task that writes the follow-up (light; never a cost notice). Fallback: followUpPrompt. */
export const ONBOARDING_FOLLOW_UP_TASK = 'onboarding.follow_up';

/** `details.issues[].code` on ['value'] when an answer does not fit its question (400). */
export const ONBOARDING_ANSWER_ISSUE_CODES = [
  /** A string for a multiple-choice question, a list for any other. */
  'invalid_type',
  /** A chip value that is not one of the question's options, or the same chip twice. */
  'invalid_option',
  /** More chips than `maxChoices`. */
  'too_many_choices',
  /** Longer than the question's `maxLength`. */
  'too_long',
  /** Not a web address (http or https, with a domain). */
  'invalid_url',
  /** Not a phone number in the business's country (or with a country code). */
  'invalid_phone',
] as const;

// ---- Answers -------------------------------------------------------------------------------------------

/** How an answer was given (analytics and the summary card). */
export const ANSWER_SOURCES = ['typed', 'chip', 'suggestion', 'suggestion_edited'] as const;
export const answerSourceSchema = z.enum(ANSWER_SOURCES);

/**
 * `value` is a string for plain, url and describing questions and for single choice, and an array
 * of option values for multiple choice. The server checks it against the question (options, length,
 * URL: http or https only, `https://` added when missing; phone: normalised to E.164 with the
 * business's country) and answers 400 with the issue on ['value'].
 */
export const onboardingAnswerRequestSchema = z.strictObject({
  questionId: onboardingQuestionIdSchema,
  value: z.union([
    z.string().trim().min(1).max(2048),
    z.array(z.string().min(1).max(64)).min(1).max(10),
  ]),
  given: answerSourceSchema,
});
export type OnboardingAnswerRequest = z.infer<typeof onboardingAnswerRequestSchema>;

export const onboardingQuestionRequestSchema = z.strictObject({
  questionId: onboardingQuestionIdSchema,
});

// ---- Website scan ------------------------------------------------------------------------------------

export const WEBSITE_SCAN_STATES = ['queued', 'running', 'completed', 'failed'] as const;

/** Plain words are the web app's. */
export const WEBSITE_SCAN_FAILURE_REASONS = [
  'unreachable',
  'timeout',
  /** robots.txt does not allow reading the site. */
  'blocked_by_robots',
  /** The address (or a redirect) points at a private or local network: refused for safety. */
  'address_refused',
  'too_large',
  /** The pages have no readable text. */
  'no_content',
  'scan_failed',
] as const;

export const websiteScanSchema = z.strictObject({
  id: z.uuid(),
  url: z.url(),
  state: z.enum(WEBSITE_SCAN_STATES),
  failureReason: z.enum(WEBSITE_SCAN_FAILURE_REASONS).nullable(),
  canRetry: z.boolean(),
  /** Items found, once completed. */
  foundCount: z.int().nonnegative(),
  confirmedAt: isoDate.nullable(),
  startedAt: isoDate,
  finishedAt: isoDate.nullable(),
});
export type WebsiteScan = z.infer<typeof websiteScanSchema>;

/** GET …/onboarding/scan: the latest scan and, once completed, its card. */
export const websiteScanResultSchema = z.strictObject({
  scan: websiteScanSchema.nullable(),
  /** Null until the scan has completed. */
  found: foundItemsSchema.nullable(),
});
export type WebsiteScanResult = z.infer<typeof websiteScanResultSchema>;

// ---- GET …/onboarding -----------------------------------------------------------------------------------

export const onboardingAnswerSchema = z.strictObject({
  questionId: z.string(),
  value: z.union([z.string(), z.array(z.string())]),
  given: answerSourceSchema,
  answeredAt: isoDate,
  answeredBy: activityActorSchema,
});

/** A value the Brain already has for the current question (D42). */
export const onboardingFoundSchema = z.strictObject({
  questionId: z.string(),
  /** In the shape of an answer to the question: send it back unchanged to confirm it. */
  value: z.union([z.string(), z.array(z.string())]),
  /** `low`: the AI was unsure of it on the website and nobody changed it. Show "Please check". */
  confidence: z.enum(FOUND_ITEM_CONFIDENCES),
  /** `website`: from the confirmed website card. `brain`: added in the Business Brain in another way. */
  source: z.enum(['website', 'brain']),
});
export type OnboardingFound = z.infer<typeof onboardingFoundSchema>;

export const onboardingStateSchema = z.strictObject({
  status: z.enum(['in_progress', 'finished']),
  /** The questions this business is asked, in order (the Instagram question only without website). */
  questionOrder: z.array(z.string()),
  /** null: every question is answered or skipped (show the summary card), or finished. */
  currentQuestionId: z.string().nullable(),
  answers: z.array(onboardingAnswerSchema),
  skippedQuestionIds: z.array(z.string()),
  progress: z.strictObject({
    /** Answered plus skipped questions. */
    done: z.int().nonnegative(),
    total: z.int().positive(),
  }),
  /** One AI follow-up for the current describing question, when its answer was too vague. */
  followUp: z.strictObject({ questionId: z.string(), text: z.string() }).nullable(),
  /**
   * What the Business Brain already says about the current question (D42), when it was not answered in this
   * chat: ask "We found X — correct?". Null: ask the question. The server always sends it.
   */
  found: onboardingFoundSchema.nullable().optional(),
  /** The latest website scan; null when no website was given. */
  scan: websiteScanSchema.nullable(),
  startedAt: isoDate,
  finishedAt: isoDate.nullable(),
});
export type OnboardingState = z.infer<typeof onboardingStateSchema>;

// ---- GET …/onboarding/suggestions/{questionId} --------------------------------------------------------

/** The AI task behind suggestions (light; never a cost notice). */
export const ONBOARDING_SUGGEST_TASK = 'onboarding.suggest';

/**
 * Synchronous (the request waits, a few seconds at most). 3–4 suggestions for a describing question,
 * based on the website and the answers so far; from the industry starter pack when AI is
 * unavailable, the allowance is reached or this user is rate-limited (never an AI error here).
 * A question without suggestions is 400.
 */
export const onboardingSuggestionsSchema = z.strictObject({
  questionId: z.string(),
  items: z.array(z.string()).max(4),
  /** For analytics only; the screen shows both the same way. */
  from: z.enum(['ai', 'starter_pack']),
});
export type OnboardingSuggestions = z.infer<typeof onboardingSuggestionsSchema>;

// ---- GET …/onboarding/suggested-choice/{questionId} (D42) -----------------------------------------------

/** The AI task behind the suggested choice (light; never a cost notice). */
export const ONBOARDING_CHOICE_TASK = 'onboarding.choice';
export const ONBOARDING_CHOICE_REASON_MAX_LENGTH = 160;

/**
 * One suggested answer to a choice question, with a short reason. Synchronous, like the suggestions.
 * Show it as "Suggested" next to its chips; never select it for the user: they tap it, and the answer is
 * sent with `given: suggestion`.
 *
 * `suggestion: null` means there is none (AI unavailable or paused, allowance reached, or too little known):
 * show the chips alone. That is not an error. A question that is not a choice is 400.
 */
export const onboardingSuggestedChoiceSchema = z.strictObject({
  questionId: z.string(),
  suggestion: z
    .strictObject({
      /** As an answer takes it: one option value, or a list for a question with several chips. */
      value: z.union([z.string(), z.array(z.string()).min(1)]),
      reason: z.string().min(1).max(ONBOARDING_CHOICE_REASON_MAX_LENGTH),
      /** `starter_pack`: our starting point for the industry (the ad budget only). For analytics. */
      from: z.enum(['ai', 'starter_pack']),
    })
    .nullable(),
});
export type OnboardingSuggestedChoice = z.infer<typeof onboardingSuggestedChoiceSchema>;

// ---- POST …/onboarding/answers/{questionId}/write (D42) --------------------------------------------------

/** The AI task behind Write with AI in the chat (medium; no cost notice during onboarding). */
export const ONBOARDING_WRITE_TASK = 'onboarding.write';

/** Write with AI on the user's own draft of a describing answer. Another question is 400. */
export const onboardingWriteRequestSchema = z.strictObject({
  /** What the user typed so far (at most the question's `maxLength`). */
  draft: z.string().trim().min(1).max(2000),
  /** A wish in the user's words: "shorter", "more formal", "in Tamil". */
  instruction: z.string().trim().min(1).max(200).optional(),
});
export type OnboardingWriteRequest = z.infer<typeof onboardingWriteRequestSchema>;

/**
 * Synchronous. Nothing is saved: show `text` as a suggestion; when the user takes it, send it with
 * POST …/answers and `given: suggestion` (or `suggestion_edited`).
 *
 * `text: null`: the AI could not write now (unavailable, paused, allowance reached). Keep the user's draft and
 * show `suggestions`, from the industry starter pack; they are [] when `text` is set.
 */
export const onboardingWriteResultSchema = z.strictObject({
  questionId: z.string(),
  text: z.string().nullable(),
  suggestions: z.array(z.string()).max(4),
});
export type OnboardingWriteResult = z.infer<typeof onboardingWriteResultSchema>;
