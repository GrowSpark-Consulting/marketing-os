/**
 * "Explain" on a number of the Meta Ads dashboard (Week 3 plan day 21; V1 plan 3.9; D31) or of the main one (Week 8; D46):
 * plain words and up to three suggestions, from the business's own stored numbers (tasks `meta.dashboard_explain` and
 * `dashboard.explain`, medium).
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
export const MAIN_DASHBOARD_EXPLAIN_AI_TASK = 'dashboard.explain';
type ExplainTask = typeof DASHBOARD_EXPLAIN_AI_TASK | typeof MAIN_DASHBOARD_EXPLAIN_AI_TASK;

const MOST = { explanation: 1200, step: 300 };

export interface ExplainNumberInput {
  /** The number in words: `cost per lead`. */
  number: string;
  /** The numbers of both periods, as lines of text with amounts already written out. */
  facts: readonly string[];
  /** Which dashboard asks. Left out: Meta Ads. */
  task?: ExplainTask;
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

/** What the numbers are about, and where the reason of a change may be. */
const ABOUT: Record<ExplainTask, { numbers: string; causes: string }> = {
  [DASHBOARD_EXPLAIN_AI_TASK]: {
    numbers: 'the numbers of Facebook and Instagram ads',
    causes:
      'which campaign, and whether fewer people saw the ads, fewer clicked, fewer of those became leads, or the ads cost more to show',
  },
  [MAIN_DASHBOARD_EXPLAIN_AI_TASK]: {
    numbers: 'the marketing numbers of a business (ads, leads and customers)',
    causes:
      'which source or campaign, and at which step people were lost: seen, visited, became a lead, were contacted, became a customer. A customer may come from a lead of an earlier period',
  },
};

const rules = (number: string, { numbers, causes }: (typeof ABOUT)[ExplainTask]): string =>
  [
    `You explain ${numbers} to the owner of a small business who is not a marketer.`,
    `Explain this number: ${number}. Say what it is now, how it changed against the period before, and what`,
    `in the other numbers most likely caused that: ${causes}.`,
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
  { number, facts, task = DASHBOARD_EXPLAIN_AI_TASK }: ExplainNumberInput,
): Promise<{ explanation: string; nextSteps: string[]; credits: number } | null> {
  const answer = await askTwice(
    ai,
    task,
    {
      rules: rules(number, ABOUT[task]),
      input: quoted('NUMBERS', facts.join('\n')),
      schema,
      maxOutputTokens: 1200,
    },
    (json) => readExplanation(json, facts),
  );
  return answer === null ? null : { ...answer.value, credits: answer.credits };
}
