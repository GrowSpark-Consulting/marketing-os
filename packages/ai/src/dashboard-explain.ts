/**
 * "Explain" on a number of the Meta Ads dashboard (Week 3 plan day 21; V1 plan 3.9; D31): plain words and up
 * to three suggestions, from the business's own stored numbers (task `meta.dashboard_explain`, medium).
 *
 * The caller gives lines of numbers and campaign names, never anything about a customer. The answer is
 * checked, not trusted: a number that is not in those lines, or a link, makes it unusable. The suggestions
 * are text to read: nothing here changes an ad (CLAUDE.md rule 21).
 *
 * Null when the answer does not fit twice; AI errors (paused, outage, rate limit) are thrown.
 */
import { META_DASHBOARD_LIMITS } from '@marketing-os/contracts';
import { z } from 'zod';
import { quoted, UNTRUSTED_RULES } from './brain-draft.js';
import { askTwice, LINK, numbersAreKnown, oneLine, type JsonAi } from './campaign-ai.js';
import type { JsonOutputSchema } from './provider.js';

export const DASHBOARD_EXPLAIN_AI_TASK = 'meta.dashboard_explain';

const MOST = { explanation: 1200, step: 300 };

export interface ExplainNumberInput {
  /** The number in words: `cost per lead`. */
  number: string;
  /** The numbers of both periods, as lines of text with amounts already written out. */
  facts: readonly string[];
}

const text = (max: number) => z.string().transform(oneLine).pipe(z.string().min(1).max(max));
const answerSchema = z.object({
  explanation: text(MOST.explanation),
  next_steps: z.array(text(MOST.step)),
});
const schema: JsonOutputSchema = {
  name: 'number_explanation',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['explanation', 'next_steps'],
    properties: {
      explanation: { type: 'string' },
      next_steps: { type: 'array', items: { type: 'string' } },
    },
  },
};

const rules = (number: string): string =>
  [
    'You explain the numbers of Facebook and Instagram ads to the owner of a small business who is not a',
    'marketer.',
    `Explain this number: ${number}. Say what it is now, how it changed against the period before, and what`,
    'in the other numbers most likely caused that: which campaign, and whether fewer people saw the ads,',
    'fewer clicked, fewer of those became leads, or the ads cost more to show.',
    'explanation: two to five short sentences in plain English. Explain any advertising word you use.',
    `next_steps: at most ${String(META_DASHBOARD_LIMITS.nextStepsMax)} things the owner could do, most useful first, one short sentence each;`,
    'none when nothing needs doing. They are only suggestions: never say that something was changed or will',
    'be changed.',
    'Use only what the numbers show. When they do not show the reason, say so. When there is little to go on',
    '(few leads, few days), say that the change may be chance.',
    'Copy every number exactly as it is written in the numbers; never round, calculate or add another one.',
    'No links.',
    UNTRUSTED_RULES,
  ].join(' ');

export function readExplanation(
  json: unknown,
  facts: readonly string[],
): { explanation: string; nextSteps: string[] } | null {
  const parsed = answerSchema.safeParse(json);
  if (!parsed.success) return null;
  const { explanation, next_steps: steps } = parsed.data;
  const nextSteps = steps.slice(0, META_DASHBOARD_LIMITS.nextStepsMax);
  const all = [explanation, ...nextSteps].join('\n');
  return LINK.test(all) || !numbersAreKnown(all, facts) ? null : { explanation, nextSteps };
}

export async function explainNumber(
  ai: JsonAi,
  { number, facts }: ExplainNumberInput,
): Promise<{ explanation: string; nextSteps: string[]; credits: number } | null> {
  const answer = await askTwice(
    ai,
    DASHBOARD_EXPLAIN_AI_TASK,
    {
      rules: rules(number),
      input: quoted('NUMBERS', facts.join('\n')),
      schema,
      maxOutputTokens: 1200,
    },
    (json) => readExplanation(json, facts),
  );
  return answer === null ? null : { ...answer.value, credits: answer.credits };
}
