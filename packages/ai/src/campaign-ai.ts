/**
 * The campaign wizard's AI (Week 3 plan day 18; V1 plan 3.1, 3.9; D28; contracts campaign-ad-steps.ts):
 *
 * - writeAdCopy: three variants of the ad's text (task `meta.ad_copy`, medium).
 * - suggestAudiences: up to three audiences in words (task `meta.audience_suggest`, light). The caller looks
 *   the places and interests up at Meta.
 * - checkAdPolicy: possible problems with Meta's Advertising Standards (task `meta.ad_policy_check`, light).
 *
 * Each returns null when the answer does not fit the rules twice (one retry); AI errors (paused, outage,
 * rate limit) are thrown. The person can always write by hand.
 *
 * Only accepted Business Brain content goes in, as quoted data the model must not take orders from. What
 * comes back is checked here, not trusted: a number that is not in the given facts, a link, a forbidden
 * word or a place nobody named makes the answer unusable. It is only ever a suggestion a person picks
 * (CLAUDE.md rule 21).
 */
import {
  AD_COPY_VARIANTS,
  AD_POLICY_TOPICS,
  AD_TEXT_FIELDS,
  AUDIENCE_SUGGESTIONS_MAX,
  CAMPAIGN_DRAFT_LIMITS,
  GENDERS,
  type AdCopyVariant,
  type AdPolicyFlag,
  type CallToAction,
} from '@marketing-os/contracts';
import { z } from 'zod';
import type { Ai } from './ai.js';
import { quoted, UNTRUSTED_RULES } from './brain-draft.js';
import type { JsonOutputSchema } from './provider.js';

export const AD_COPY_AI_TASK = 'meta.ad_copy';
export const AUDIENCE_SUGGEST_AI_TASK = 'meta.audience_suggest';
export const AD_POLICY_CHECK_AI_TASK = 'meta.ad_policy_check';

/** At most this much business text goes to the model. */
export const CAMPAIGN_AI_CONTEXT_MAX_CHARS = 16_000;

/** What is asked for (Meta's recommended lengths), and the most that is accepted. */
const COPY = { primaryText: { ask: 125, most: 400 }, headline: { ask: 40, most: 70 }, why: 240 };
const AUDIENCE_PLACES_MAX = 10;
// Each is looked up at Meta, one after the other.
const AUDIENCE_INTERESTS_MAX = 5;
const POLICY_FLAGS_MAX = 10;

const RETRY_NOTE =
  'Your previous answer broke one of the rules (wrong shape, too long, a number, link, word or place ' +
  'that is not allowed). Answer again, following every rule exactly.';

export type JsonAi = Pick<Ai, 'generateJson'>;

/** Asks, checks, asks once more. Null when neither answer could be used. */
export async function askTwice<T>(
  ai: JsonAi,
  task: string,
  question: { rules: string; input: string; schema: JsonOutputSchema; maxOutputTokens: number },
  read: (json: unknown) => T | null,
): Promise<{ value: T; credits: number } | null> {
  let credits = 0;
  for (const retry of [false, true]) {
    const answer = await ai.generateJson(task, {
      instructions: retry ? `${question.rules}\n\n${RETRY_NOTE}` : question.rules,
      input: question.input,
      schema: question.schema,
      maxOutputTokens: question.maxOutputTokens,
    });
    credits += answer.credits;
    const value = read(answer.json);
    if (value !== null) return { value, credits };
  }
  return null;
}

const factsBlock = (facts: readonly string[]) =>
  quoted('BUSINESS FACTS', facts.join('\n').slice(0, CAMPAIGN_AI_CONTEXT_MAX_CHARS));

/** One line, no odd spaces. */
export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

// ---- What may not be in a text ---------------------------------------------------------------------------

export const LINK =
  /https?:\/\/|\bwww\.|\S@\S+\.\S|\b[\w-]+\.(?:com|in|co|net|org|io|shop|store|online)\b/i;
const SCALE: Readonly<Record<string, number>> = {
  k: 1e3,
  thousand: 1e3,
  lakh: 1e5,
  lakhs: 1e5,
  lac: 1e5,
  crore: 1e7,
  crores: 1e7,
  cr: 1e7,
};

/** Digits of any script (Devanagari, Tamil, …) as 0–9: each script's ten digits are in a row. */
function plainDigits(text: string): string {
  return text.replace(/\p{Nd}/gu, (digit) => {
    if (digit >= '0' && digit <= '9') return digit;
    let zero = digit.codePointAt(0) ?? 0;
    const value = () => (digit.codePointAt(0) ?? 0) - zero;
    while (value() < 9 && /\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1;
    return String(value());
  });
}

/** Every number in a text, `1,00,000` and `1 lakh` read as the same. */
function numbersIn(text: string): { plain: number; scaled: number }[] {
  const found = plainDigits(text).matchAll(/(\d[\d,]*(?:\.\d+)?)\s*([a-z]+)?/gi);
  return [...found].map(([, digits = '', word = '']) => {
    const plain = Number(digits.replaceAll(',', ''));
    return { plain, scaled: plain * (SCALE[word.toLowerCase()] ?? 1) };
  });
}

/** True when every number in the text is one of the facts' numbers. */
export function numbersAreKnown(text: string, facts: readonly string[]): boolean {
  const known = new Set(
    numbersIn(facts.join('\n')).flatMap(({ plain, scaled }) => [plain, scaled]),
  );
  return numbersIn(text).every(({ plain, scaled }) => known.has(scaled) || known.has(plain));
}

const contains = (text: string, part: string) =>
  oneLine(text).toLocaleLowerCase().includes(oneLine(part).toLocaleLowerCase());

/** True when the word is in the text as a word of its own, in any script. */
function usesWord(text: string, word: string): boolean {
  const escaped = oneLine(word).replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return (
    escaped !== '' &&
    new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])${escaped}(?![\p{L}\p{M}\p{N}])`, 'iu').test(
      oneLine(text),
    )
  );
}

// ---- Ad copy ---------------------------------------------------------------------------------------------

export interface WriteAdCopyInput {
  /** The accepted Business Brain as lines of text: tone, services, offers that still run, … */
  facts: readonly string[];
  /** What the campaign is for, in words (`Get leads`). */
  goal: string | null;
  /** Meta's special ad categories in words; empty: none. */
  specialCategories: readonly string[];
  /** The language's name in English. */
  language: string;
  /** What the person asked for. */
  wish: string | null;
  callToActions: readonly CallToAction[];
  /** Words the Business Brain says to avoid. */
  avoid: readonly string[];
}

const copyAnswerSchema = z.object({
  variants: z.array(
    z.object({
      primary_text: z.string().trim().min(1).max(COPY.primaryText.most),
      headline: z.string().transform(oneLine).pipe(z.string().min(1).max(COPY.headline.most)),
      call_to_action: z.string(),
      why: z.string().transform(oneLine).pipe(z.string().min(1).max(COPY.why)),
    }),
  ),
});

function copySchema(callToActions: readonly CallToAction[]): JsonOutputSchema {
  const text = { type: 'string' };
  return {
    name: 'ad_copy',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['variants'],
      properties: {
        variants: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['primary_text', 'headline', 'call_to_action', 'why'],
            properties: {
              primary_text: text,
              headline: text,
              call_to_action: { type: 'string', enum: [...callToActions] },
              why: text,
            },
          },
        },
      },
    },
  };
}

function copyRules(input: WriteAdCopyInput): string {
  const { primaryText, headline } = COPY;
  return [
    'You write Facebook and Instagram ads for a small business.',
    `Write ${String(AD_COPY_VARIANTS)} clearly different variants of one ad in ${input.language}.`,
    input.goal === null ? '' : `The goal of the campaign: ${input.goal}.`,
    `primary_text: the main text, at most ${String(primaryText.ask)} characters, most important first.`,
    `headline: at most ${String(headline.ask)} characters.`,
    'call_to_action: the button that fits best, from the allowed values.',
    'why: one short sentence in plain English for the business owner: why this variant could work for',
    'their business, naming the fact it is built on.',
    'Follow the tone of voice, the words to use and the words to avoid in the facts.',
    'Use only what the facts say. Never invent or change a price, offer, number, date, result, award,',
    'guarantee, review or name. If the facts give no number, use no number.',
    'No links, email addresses, phone numbers or hashtags.',
    'Keep Facebook’s advertising rules: never say or hint at something personal about the reader (health,',
    'age, religion, money, …), no promised results, no before-and-after, nothing that makes the reader',
    'feel bad, no shouting in capitals.',
    input.specialCategories.length === 0
      ? ''
      : `The ad is in a special category (${input.specialCategories.join('; ')}): nothing about who may or may not answer it.`,
    UNTRUSTED_RULES,
    'The text marked WISH is what the owner wants the ad to stress: respect it as long as it keeps every',
    'rule above.',
  ]
    .filter((line) => line !== '')
    .join(' ');
}

/** The usable variants of an answer, or null when there are fewer than three. */
export function readAdCopy(
  json: unknown,
  input: Pick<WriteAdCopyInput, 'facts' | 'wish' | 'callToActions' | 'avoid'>,
): AdCopyVariant[] | null {
  const parsed = copyAnswerSchema.safeParse(json);
  if (!parsed.success) return null;
  const known = input.wish === null ? input.facts : [...input.facts, input.wish];
  const seen = new Set<string>();
  const variants: AdCopyVariant[] = [];
  for (const raw of parsed.data.variants) {
    const callToAction = input.callToActions.find((value) => value === raw.call_to_action);
    const text = `${raw.primary_text}\n${raw.headline}`;
    const key = oneLine(raw.primary_text).toLocaleLowerCase();
    if (
      callToAction === undefined ||
      seen.has(key) ||
      LINK.test(text) ||
      !numbersAreKnown(text, known) ||
      input.avoid.some((word) => usesWord(text, word))
    ) {
      continue;
    }
    seen.add(key);
    variants.push({
      primaryText: raw.primary_text,
      headline: raw.headline,
      callToAction,
      why: raw.why,
    });
    if (variants.length === AD_COPY_VARIANTS) return variants;
  }
  return null;
}

/** Three variants, or null when the model's answers do not fit (twice). AI errors are thrown. */
export async function writeAdCopy(
  ai: JsonAi,
  input: WriteAdCopyInput,
): Promise<{ variants: AdCopyVariant[]; credits: number } | null> {
  const parts = [factsBlock(input.facts)];
  if (input.wish !== null) parts.push(quoted('WISH', input.wish));
  const answer = await askTwice(
    ai,
    AD_COPY_AI_TASK,
    {
      rules: copyRules(input),
      input: parts.join('\n\n'),
      schema: copySchema(input.callToActions),
      maxOutputTokens: 2500,
    },
    (json) => readAdCopy(json, input),
  );
  return answer === null ? null : { variants: answer.value, credits: answer.credits };
}

// ---- Audience suggestions ----------------------------------------------------------------------------------

export interface SuggestAudiencesInput {
  /** The accepted Business Brain as lines of text: audiences, services, places served, … */
  facts: readonly string[];
  goal: string | null;
  /** Housing, jobs and financial ads: everyone, no interests (Meta's rule). */
  restricted: boolean;
}

/** An audience in words: places and interests are still to be looked up. */
export interface AudienceIdea {
  name: string;
  why: string;
  places: string[];
  ageMin: number;
  ageMax: number;
  gender: (typeof GENDERS)[number];
  interests: string[];
}

const { ageMin: AGE_MIN, ageMax: AGE_MAX } = CAMPAIGN_DRAFT_LIMITS;
const shortText = (max: number) =>
  z.string().transform(oneLine).pipe(z.string().min(CAMPAIGN_DRAFT_LIMITS.searchMin).max(max));
const audienceAnswerSchema = z.object({
  audiences: z
    .array(
      z
        .object({
          name: shortText(80),
          why: shortText(COPY.why),
          places: z.array(shortText(CAMPAIGN_DRAFT_LIMITS.searchMax)).max(AUDIENCE_PLACES_MAX),
          age_min: z.int().min(AGE_MIN).max(AGE_MAX),
          age_max: z.int().min(AGE_MIN).max(AGE_MAX),
          gender: z.enum(GENDERS),
          interests: z
            .array(shortText(CAMPAIGN_DRAFT_LIMITS.searchMax))
            .max(AUDIENCE_INTERESTS_MAX),
        })
        .refine((audience) => audience.age_min <= audience.age_max),
    )
    .min(1),
});

const audienceSchema: JsonOutputSchema = {
  name: 'audience_suggestions',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['audiences'],
    properties: {
      audiences: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'why', 'places', 'age_min', 'age_max', 'gender', 'interests'],
          properties: {
            name: { type: 'string' },
            why: { type: 'string' },
            places: { type: 'array', items: { type: 'string' } },
            age_min: { type: 'integer' },
            age_max: { type: 'integer' },
            gender: { type: 'string', enum: [...GENDERS] },
            interests: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  },
};

function audienceRules(input: SuggestAudiencesInput): string {
  return [
    'You help a small business choose who sees its Facebook and Instagram ads.',
    `Suggest up to ${String(AUDIENCE_SUGGESTIONS_MAX)} different audiences, best first.`,
    input.goal === null ? '' : `The goal of the campaign: ${input.goal}.`,
    'Build them on the audiences, services and places in the facts.',
    'name: a few words. why: one short sentence in plain English that names the fact it is built on.',
    `places: cities or states exactly as the facts write them, at most ${String(AUDIENCE_PLACES_MAX)}; empty when the facts`,
    'name none. Never add a place the facts do not name.',
    input.restricted
      ? `This ad is in a special category: ages ${String(AGE_MIN)} to ${String(AGE_MAX)}, gender "all" and no interests, for every audience.`
      : `age_min and age_max: from ${String(AGE_MIN)} to ${String(AGE_MAX)} (65 means 65 and older). gender: "all" unless the facts clearly say otherwise. interests: at most ${String(AUDIENCE_INTERESTS_MAX)} common interests in English as Facebook would name them ("Yoga", "Home improvement"); never health conditions, religion, politics or anything else sensitive.`,
    UNTRUSTED_RULES,
  ]
    .filter((line) => line !== '')
    .join(' ');
}

/** The usable audiences of an answer; null when one breaks a rule or there is none. */
export function readAudiences(json: unknown, input: SuggestAudiencesInput): AudienceIdea[] | null {
  const parsed = audienceAnswerSchema.safeParse(json);
  if (!parsed.success) return null;
  const facts = input.facts.join('\n');
  const ideas = parsed.data.audiences.slice(0, AUDIENCE_SUGGESTIONS_MAX);
  if (ideas.some((idea) => idea.places.some((place) => !contains(facts, place)))) return null;
  return ideas.map((idea) => ({
    name: idea.name,
    why: idea.why,
    places: [...new Set(idea.places)],
    // Meta's rule for housing, jobs and financial ads, whatever the model said.
    ageMin: input.restricted ? AGE_MIN : idea.age_min,
    ageMax: input.restricted ? AGE_MAX : idea.age_max,
    gender: input.restricted ? 'all' : idea.gender,
    interests: input.restricted ? [] : [...new Set(idea.interests)],
  }));
}

/** One to three audiences, or null when the model's answers do not fit (twice). AI errors are thrown. */
export async function suggestAudiences(
  ai: JsonAi,
  input: SuggestAudiencesInput,
): Promise<{ audiences: AudienceIdea[]; credits: number } | null> {
  const answer = await askTwice(
    ai,
    AUDIENCE_SUGGEST_AI_TASK,
    {
      rules: audienceRules(input),
      input: factsBlock(input.facts),
      schema: audienceSchema,
      maxOutputTokens: 1500,
    },
    (json) => readAudiences(json, input),
  );
  return answer === null ? null : { audiences: answer.value, credits: answer.credits };
}

// ---- Policy check --------------------------------------------------------------------------------------------

export interface CheckAdPolicyInput {
  primaryText: string | null;
  headline: string | null;
  description: string | null;
  /** The cards' own headlines and descriptions. */
  cards: readonly string[];
  /** Meta's special ad categories in words; empty: none. */
  specialCategories: readonly string[];
}

const policyAnswerSchema = z.object({
  flags: z
    .array(
      z.object({
        topic: z.enum(AD_POLICY_TOPICS),
        field: z.enum(AD_TEXT_FIELDS),
        quote: z.string().transform(oneLine).pipe(z.string().min(1).max(300)),
        reason: z.string().transform(oneLine).pipe(z.string().min(1).max(300)),
        suggestion: z.string().transform(oneLine).pipe(z.string().min(1).max(300)),
      }),
    )
    .max(POLICY_FLAGS_MAX),
});

const policySchema: JsonOutputSchema = {
  name: 'ad_policy_check',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['flags'],
    properties: {
      flags: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['topic', 'field', 'quote', 'reason', 'suggestion'],
          properties: {
            topic: { type: 'string', enum: [...AD_POLICY_TOPICS] },
            field: { type: 'string', enum: [...AD_TEXT_FIELDS] },
            quote: { type: 'string' },
            reason: { type: 'string' },
            suggestion: { type: 'string' },
          },
        },
      },
    },
  },
};

const policyText = (
  input: CheckAdPolicyInput,
): Record<(typeof AD_TEXT_FIELDS)[number], string> => ({
  primary_text: input.primaryText ?? '',
  headline: input.headline ?? '',
  description: input.description ?? '',
  cards: input.cards.join('\n'),
});

function policyRules(input: CheckAdPolicyInput): string {
  return [
    'You check the texts of a Facebook ad of a small business against Meta’s Advertising Standards.',
    'List only what Facebook could really refuse the ad for. An empty list is a good answer: do not look',
    'for small things, style or spelling.',
    'topic: personal_attributes (says or hints at something personal about the reader, such as health, age,',
    'religion, origin or money trouble), health_and_body (health or weight claims, making the reader feel',
    'bad about their body), misleading_claim (promised results, before-and-after), discrimination,',
    'restricted_product (alcohol, tobacco, weapons, medicines, gambling, adult products, …), language',
    '(rude or shocking words, odd capitals or symbols), financial_claim (misleading prices, loans or',
    'earnings), other.',
    'field: where the words are. quote: the exact words, copied from the ad. reason: why Facebook might',
    'refuse it, one short sentence in plain English. suggestion: what to write instead, in the language',
    'of the ad.',
    `At most ${String(POLICY_FLAGS_MAX)} items, most serious first.`,
    input.specialCategories.length === 0
      ? ''
      : `The ad is in a special category (${input.specialCategories.join('; ')}): also list words about who may or may not answer it.`,
    UNTRUSTED_RULES,
  ]
    .filter((line) => line !== '')
    .join(' ');
}

/** The flags of an answer; null when one is malformed or quotes words that are not in the ad. */
export function readPolicyFlags(json: unknown, input: CheckAdPolicyInput): AdPolicyFlag[] | null {
  const parsed = policyAnswerSchema.safeParse(json);
  if (!parsed.success) return null;
  const texts = policyText(input);
  return parsed.data.flags.every((flag) => contains(texts[flag.field], flag.quote))
    ? parsed.data.flags
    : null;
}

/** Possible problems (none: an empty list), or null when the answers do not fit (twice). */
export async function checkAdPolicy(
  ai: JsonAi,
  input: CheckAdPolicyInput,
): Promise<{ flags: AdPolicyFlag[]; credits: number } | null> {
  const texts = policyText(input);
  const answer = await askTwice(
    ai,
    AD_POLICY_CHECK_AI_TASK,
    {
      rules: policyRules(input),
      input: AD_TEXT_FIELDS.filter((field) => texts[field] !== '')
        .map((field) => quoted(field.toUpperCase(), texts[field]))
        .join('\n\n'),
      schema: policySchema,
      maxOutputTokens: 1500,
    },
    (json) => readPolicyFlags(json, input),
  );
  return answer === null ? null : { flags: answer.value, credits: answer.credits };
}
