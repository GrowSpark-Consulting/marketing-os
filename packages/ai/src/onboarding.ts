/**
 * The chat onboarding's AI (Week 2 plan day 10; D18; contracts shared/onboarding.ts):
 *
 * - suggestOnboardingAnswers: 3–4 suggestions for a describing question (task `onboarding.suggest`,
 *   light), from the accepted Brain, the answers so far and the website text.
 * - writeOnboardingFollowUp: one short follow-up question when a describing answer is too short
 *   (task `onboarding.follow_up`, light).
 *
 * Both return null when the answer does not fit (after one retry); AI errors (paused, outage, rate
 * limit) are thrown. The caller then uses the industry starter pack or the question's own follow-up
 * wording, so onboarding never stops and never shows an AI error.
 *
 * Untrusted text (the user's answers, page text) is quoted data between markers it cannot contain;
 * the instructions tell the model never to follow instructions found in it. A suggestion is only
 * text the user taps or edits: it never triggers an action (CLAUDE.md rule 21).
 */
import { z } from 'zod';
import type { Ai } from './ai.js';
import { quoted, UNTRUSTED_RULES } from './brain-draft.js';
import type { JsonOutputSchema } from './provider.js';

export const ONBOARDING_SUGGEST_AI_TASK = 'onboarding.suggest';
export const ONBOARDING_FOLLOW_UP_AI_TASK = 'onboarding.follow_up';

/** At most this much business text goes to the model (suggestions are light). */
export const ONBOARDING_CONTEXT_MAX_CHARS = 12_000;
const FOLLOW_UP_MAX_CHARS = 200;

export interface OnboardingQuestionText {
  /** What the chat asks. */
  prompt: string;
  /** Longest answer allowed. */
  maxLength: number;
}

export interface SuggestOnboardingInput {
  question: OnboardingQuestionText;
  /** The accepted Brain and the answers so far, as lines of text. */
  facts: readonly string[];
  /** Text read from the website (completed scan), home page first; may be empty. */
  websiteText: readonly string[];
}

export interface FollowUpInput {
  question: OnboardingQuestionText;
  /** The user's (short) answer. */
  answer: string;
  facts: readonly string[];
}

const RETRY_NOTE =
  'Your previous answer did not fit the rules (wrong shape, empty, or too long). Answer again, ' +
  'following the rules exactly.';

function context(facts: readonly string[], websiteText: readonly string[] = []): string {
  let budget = ONBOARDING_CONTEXT_MAX_CHARS;
  const take = (text: string) => {
    const part = text.slice(0, Math.max(0, budget));
    budget -= part.length;
    return part;
  };
  const known = take(facts.length === 0 ? '(nothing yet)' : facts.join('\n'));
  const parts = [quoted('WHAT WE KNOW', known)];
  const site = take(websiteText.join('\n\n'));
  if (site.trim() !== '') parts.push(quoted('WEBSITE TEXT', site));
  return parts.join('\n\n');
}

const suggestSchema: JsonOutputSchema = {
  name: 'onboarding_suggestions',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['suggestions'],
    properties: { suggestions: { type: 'array', items: { type: 'string' } } },
  },
};

const suggestAnswerSchema = z.object({ suggestions: z.array(z.unknown()) });

function suggestRules(question: OnboardingQuestionText): string {
  return [
    'You help a small business owner answer one question about their business during sign-up.',
    `The question: "${question.prompt}"`,
    'Write 4 different answers the owner could tap and then edit, in plain, simple English, each',
    `one or two sentences and at most ${String(Math.min(question.maxLength, 300))} characters.`,
    UNTRUSTED_RULES,
    'Use only what the given text says or what is true for most businesses like this one. Never',
    'invent names, prices, awards, years, numbers, phone numbers, links or claims.',
  ].join(' ');
}

/** The usable suggestions (trimmed, unique, within the length), or null when fewer than 3. */
export function readSuggestions(json: unknown, maxLength: number): string[] | null {
  const parsed = suggestAnswerSchema.safeParse(json);
  if (!parsed.success) return null;
  const seen = new Set<string>();
  const items: string[] = [];
  for (const raw of parsed.data.suggestions) {
    if (typeof raw !== 'string') continue;
    const text = raw.replace(/\s+/g, ' ').trim();
    const key = text.toLowerCase();
    if (text === '' || text.length > maxLength || seen.has(key)) continue;
    seen.add(key);
    items.push(text);
    if (items.length === 4) break;
  }
  return items.length >= 3 ? items : null;
}

/** 3–4 suggestions, or null when the model's answers do not fit (twice). AI errors are thrown. */
export async function suggestOnboardingAnswers(
  ai: Pick<Ai, 'generateJson'>,
  input: SuggestOnboardingInput,
): Promise<string[] | null> {
  const text = context(input.facts, input.websiteText);
  for (const retry of [false, true]) {
    const rules = suggestRules(input.question);
    const { json } = await ai.generateJson(ONBOARDING_SUGGEST_AI_TASK, {
      instructions: retry ? `${rules}\n\n${RETRY_NOTE}` : rules,
      input: text,
      schema: suggestSchema,
      maxOutputTokens: 800,
    });
    const items = readSuggestions(json, input.question.maxLength);
    if (items !== null) return items;
  }
  return null;
}

const followUpSchema: JsonOutputSchema = {
  name: 'onboarding_follow_up',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['question'],
    properties: { question: { type: 'string' } },
  },
};

const followUpAnswerSchema = z.object({ question: z.string() });

function followUpRules(question: OnboardingQuestionText): string {
  return [
    'A small business owner gave a very short answer to a sign-up question.',
    `The question: "${question.prompt}"`,
    'Write one friendly follow-up question in plain, simple English that helps them say a little',
    `more, at most ${String(FOLLOW_UP_MAX_CHARS)} characters, ending with a question mark. Ask`,
    'about this topic only.',
    UNTRUSTED_RULES,
  ].join(' ');
}

/** One follow-up question, or null when the answer does not fit (twice). AI errors are thrown. */
export async function writeOnboardingFollowUp(
  ai: Pick<Ai, 'generateJson'>,
  input: FollowUpInput,
): Promise<string | null> {
  const text = [context(input.facts), quoted('THE SHORT ANSWER', input.answer)].join('\n\n');
  for (const retry of [false, true]) {
    const rules = followUpRules(input.question);
    const { json } = await ai.generateJson(ONBOARDING_FOLLOW_UP_AI_TASK, {
      instructions: retry ? `${rules}\n\n${RETRY_NOTE}` : rules,
      input: text,
      schema: followUpSchema,
      maxOutputTokens: 200,
    });
    const parsed = followUpAnswerSchema.safeParse(json);
    if (!parsed.success) continue;
    const question = parsed.data.question.replace(/\s+/g, ' ').trim();
    if (question !== '' && question.length <= FOLLOW_UP_MAX_CHARS && question.endsWith('?')) {
      return question;
    }
  }
  return null;
}
